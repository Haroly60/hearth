"""Albums and releases that are not in the library (owner 2026-12-05): «послушать альбом, не скачивая».

* /deezer/albums, /deezer/album/{id} — find an album; its tracks with 30 s Deezer previews (no downloads) and
  the library track where we already have one.
* /listen/prepare — «Слушать целиком»: the asked tracks are fetched into the «Поток» cache (origin «listen»,
  preview rows: never the library unless ♥ / «+ в библиотеку»). The player asks for the current and the next two
  only, so an album is fetched as it is heard, not all at once.
* /artists/{name}/releases — the artist's discography on Deezer, newest first, with what is in the library.
* /releases/new — new releases of the artists heard most (Главная), refreshed once a day in the background.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import Counter

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import Album, IngestItem, Track
from ..ingest.canon import Canon
from ..ingest.pipeline import new_item
from ..library.dedup import _title_key, album_key, name_key
from ..metadata.http import ApiClient
from ..metadata.sources import Deezer
from ..textio import read_json, write_json
from .deps import get_app, get_session
from .library import query_tracks

router = APIRouter()
log = logging.getLogger("hearth.listen")
DZ = Deezer.BASE
NEW_DAYS = 60  # «new» = released within two months
NEW_TTL_S = 86_400
NEW_ARTISTS = 50  # top artists by affinity checked for new releases (one cached request each)
_new_lock = threading.Lock()
_new_running = threading.Event()


def _api(app: App) -> ApiClient:
    return ApiClient(app.db, app.cfg.user_agent)


def _album_card(d: dict) -> dict:
    return {"deezer_id": d.get("id"), "title": d.get("title", ""),
            "artist": (d.get("artist") or {}).get("name", ""), "cover": d.get("cover_xl") or d.get("cover_big"),
            "cover_small": d.get("cover_medium"), "release_date": d.get("release_date"),
            "record_type": d.get("record_type"), "nb_tracks": d.get("nb_tracks"), "explicit": d.get("explicit_lyrics")}


@router.get("/deezer/albums")
def search_albums(q: str, limit: int = 12, app: App = Depends(get_app)):
    res = _api(app).get_json(f"{DZ}/search/album", {"q": q, "limit": max(1, min(50, limit))}) or {}
    return [_album_card(d) for d in res.get("data") or []]


def _library_index(s: Session, user_id: str) -> tuple[dict[int, str], dict[tuple[str, str], str]]:
    """deezer id -> track id, (title key, primary artist key) -> track id; preview (cached) tracks too."""
    by_dz: dict[int, str] = {}
    by_title: dict[tuple[str, str], str] = {}
    for tid, dz, title, arts, preview in s.execute(select(Track.id, Track.deezer_id, Track.title, Track.artists_json,
                                                          Track.preview).where(Track.user_id == user_id,
                                                                               Track.deleted.is_(False))):
        if dz:
            by_dz.setdefault(int(dz), tid)
        if arts and (not preview or (_title_key(title), name_key(arts[0])) not in by_title):
            by_title[(_title_key(title), name_key(arts[0]))] = tid  # a library track beats a cached one
    return by_dz, by_title


@router.get("/deezer/album/{album_id}")
def album(album_id: int, app: App = Depends(get_app), s: Session = Depends(get_session)):
    d = _api(app).get_json(f"{DZ}/album/{album_id}") or {}
    if not d or "error" in d:
        raise HTTPException(404, "album not found")
    by_dz, by_title = _library_index(s, app.user_id)
    rows = (d.get("tracks") or {}).get("data") or []
    ids = []
    tracks = []
    for i, tr in enumerate(rows):
        artist = (tr.get("artist") or {}).get("name", "")
        tid = by_dz.get(tr.get("id")) or by_title.get((_title_key(tr.get("title", "")), name_key(artist)))
        if tid:
            ids.append(tid)
        tracks.append({"deezer_id": tr.get("id"), "position": i + 1, "title": tr.get("title", ""),
                       "artists": [artist] if artist else [], "duration_ms": (tr.get("duration") or 0) * 1000,
                       "explicit": tr.get("explicit_lyrics"), "preview": tr.get("preview") or None, "track_id": tid})
    lib = {t["id"]: t for t in query_tracks(s, app.user_id, (Track.id.in_(ids),), include_preview=True)} if ids else {}
    for t in tracks:  # «in the library» = a real library track, not one sitting in the «Поток» cache
        t["in_library"] = bool(t["track_id"] and t["track_id"] in lib and not lib[t["track_id"]].get("preview"))
        t["track"] = lib.get(t["track_id"]) if t["track_id"] else None
    contributors = [c.get("name", "") for c in d.get("contributors") or []] or [(d.get("artist") or {}).get("name", "")]
    genres = [g.get("name") for g in (d.get("genres") or {}).get("data") or []]
    return {**_album_card(d), "artists": contributors, "genres": genres, "tracks": tracks,
            "in_library_count": sum(t["in_library"] for t in tracks)}


# ---------------------------------------------------------------- «Слушать целиком»

class Prepare(BaseModel):
    deezer_ids: list[int]


@router.post("/listen/prepare")
def prepare(body: Prepare, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    """For each Deezer track: the library / cached track if we have it, else a «listen» ingest into the cache.
    Answers at once; call again to see the state ([{deezer_id, track_id, status, reason}])."""
    api = _api(app)
    dz = Deezer(api)
    by_dz, by_title = _library_index(s, app.user_id)
    items = {}
    for it in s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "listen")
                        .order_by(IngestItem.created_at)):
        k = (it.canon_json or {}).get("extra", {}).get("listen_dz")
        if k is not None:
            items[int(k)] = it  # the newest per track
    out, kicked = [], False
    flow = request.app.state.flow
    for did in body.deezer_ids[:5]:
        tid = by_dz.get(did)
        it = items.get(did)
        if tid is None and it is not None and it.track_id and it.status == "done":
            t = s.get(Track, it.track_id)
            tid = it.track_id if t is not None and not t.deleted else None
        if tid is None and (it is None or it.status == "failed"):
            c = dz.track(str(did))
            if c is None:
                out.append({"deezer_id": did, "track_id": None, "status": "not_found", "reason": "нет в Deezer"})
                continue
            tid = by_title.get((_title_key(c.title), name_key(c.artists[0] if c.artists else "")))
            if tid is None:
                canon = Canon(title=c.title, artists=c.artists, duration_ms=c.duration_ms, isrc=c.isrc,
                              explicit=c.explicit, album=c.album, year=c.year, deezer_id=c.source_id,
                              preview=c.preview, cover_url=c.cover_url, source="deezer", extra={"listen_dz": did})
                new_item(app, canon.query_text, origin="listen", canon=canon)
                kicked = True
                out.append({"deezer_id": did, "track_id": None, "status": "queued", "reason": None})
                continue
        if tid is not None:
            flow.listen.add(tid)
            out.append({"deezer_id": did, "track_id": tid, "status": "ready", "reason": None})
        else:
            reason = "; ".join(it.reasons_json or []) if it.status == "not_found" else it.error
            out.append({"deezer_id": did, "track_id": None, "status": it.status, "reason": reason})
    if kicked:
        request.app.state.ingest.kick()
    if len(flow.listen) > 12:  # only the album being heard needs protection
        flow.listen = set(list(flow.listen)[-12:])
    ids = [o["track_id"] for o in out if o["track_id"]]
    rows = {t["id"]: t for t in query_tracks(s, app.user_id, (Track.id.in_(ids),), include_preview=True)} if ids else {}
    for o in out:
        o["track"] = rows.get(o["track_id"]) if o["track_id"] else None
    return out


# ---------------------------------------------------------------- discography and new releases

def _artist_id(app: App, api: ApiClient, name: str) -> int | None:
    from ..recs import graph as G

    key = name_key(name)
    aid = (G.load(app)["artists"].get(key) or {}).get("id")
    if aid:
        return aid
    for a in (api.get_json(f"{DZ}/search/artist", {"q": name, "limit": 5}) or {}).get("data") or []:
        if name_key(a.get("name", "")) == key:
            return a["id"]
    return None


def _owned_albums(s: Session, user_id: str) -> set[tuple[str, str]]:
    """(album key, artist key) of every library album, plus single-track «albums» by track title. Albums only
    with real library tracks: one heard through the «Поток» cache (preview rows) is not owned."""
    out = set()
    real = select(Track.album_id).where(Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False))
    for title, arts in s.execute(select(Album.title, Album.artists_json).where(
            Album.user_id == user_id, Album.deleted.is_(False), Album.id.in_(real))):
        for a in arts or []:
            out.add((album_key(title), name_key(a)))
    for title, arts in s.execute(select(Track.title, Track.artists_json).where(
            Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False))):
        for a in arts or []:
            out.add((album_key(title), name_key(a)))
    return out


def releases_of(app: App, name: str, owned: set | None = None, api: ApiClient | None = None) -> list[dict]:
    api = api or _api(app)
    aid = _artist_id(app, api, name)
    if not aid:
        return []
    if owned is None:
        with app.db.session() as s:
            owned = _owned_albums(s, app.user_id)
    res = api.get_json(f"{DZ}/artist/{aid}/albums", {"limit": 100}) or {}
    key = name_key(name)
    today = time.strftime("%Y-%m-%d")
    cutoff = time.strftime("%Y-%m-%d", time.localtime(time.time() - NEW_DAYS * 86_400))
    out = []
    for d in res.get("data") or []:
        card = _album_card(d)
        card["artist"] = card["artist"] or name
        card["in_library"] = (album_key(card["title"]), key) in owned
        rd = card.get("release_date") or ""
        card["new"] = cutoff <= rd <= today
        out.append(card)
    out.sort(key=lambda c: c.get("release_date") or "", reverse=True)
    return out


@router.get("/artists/{name}/releases")
def artist_releases(name: str, app: App = Depends(get_app)):
    return releases_of(app, name)


def _new_path(app: App):
    return app.cfg.data_dir / "reports" / "new_releases.json"


def refresh_new(app: App) -> list[dict]:
    """New releases (≤ NEW_DAYS) of the most-heard artists that are not in the library. ~1 request per artist."""
    from ..recs.engine import load_taste

    with app.db.session() as s:
        taste = load_taste(s, app.user_id)
        owned = _owned_albums(s, app.user_id)
    api = _api(app)
    own = Counter(t.artists[0] for t in taste.tracks.values() if t.artists and not t.preview)
    # ≥ 2 own tracks in the library: a guest on one song is not «your artist», and Deezer glues namesakes together
    top = sorted((k for k, v in taste.artist_aff.items() if v > 0 and own[k] >= 2),
                 key=lambda k: -taste.artist_aff[k])[:NEW_ARTISTS]
    items = []
    for k in top:
        name = taste.display.get(k) or k
        try:
            rel = releases_of(app, name, owned, api)
        except Exception as e:
            log.warning("releases %s: %s", name, e)
            continue
        for r in rel:
            if r["new"] and not r["in_library"]:
                items.append({**r, "artist": r["artist"] or name, "score": round(taste.artist_aff.get(k, 0), 2)})
    seen, uniq = set(), []
    for r in sorted(items, key=lambda r: r.get("release_date") or "", reverse=True):
        if r["deezer_id"] not in seen:
            seen.add(r["deezer_id"])
            uniq.append(r)
    p = _new_path(app)
    p.parent.mkdir(parents=True, exist_ok=True)
    write_json(p, {"at": time.time(), "items": uniq})
    return uniq


@router.get("/releases/new")
def new_releases(app: App = Depends(get_app)):
    """Cached list at once; refreshed in the background when older than a day."""
    try:
        d = read_json(_new_path(app))
    except (OSError, ValueError):
        d = {}
    stale = time.time() - (d.get("at") or 0) > NEW_TTL_S
    if stale and not _new_running.is_set():
        _new_running.set()

        def run():
            try:
                with _new_lock:
                    refresh_new(app)
            except Exception as e:
                log.warning("new releases: %s", e)
            finally:
                _new_running.clear()

        threading.Thread(target=run, name="new-releases", daemon=True).start()
    return {"items": d.get("items") or [], "updating": _new_running.is_set(), "at": d.get("at")}
