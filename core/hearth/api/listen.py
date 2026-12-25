"""Albums and releases that are not in the library (owner 2026-12-05): «послушать альбом, не скачивая».

* /deezer/albums, /deezer/album/{id} — find an album; its tracks with 30 s Deezer previews (no downloads) and
  the library track where we already have one.
* /listen/prepare — «Слушать целиком»: the asked tracks are fetched into the «Поток» cache (origin «listen»,
  preview rows: never the library unless ♥ / «+ в библиотеку»). The player asks for the current and the next two
  only, so an album is fetched as it is heard, not all at once.
* /sc/albums, /sc/album/{id}, /sc/add — the same for SoundCloud sets (albums that exist only there). No previews
  (SoundCloud streams are HLS); a track is fetched by its exact link, nothing is guessed.
* /artists/{name}/releases — the artist's discography on Deezer, newest first, with what is in the library.
* /releases/new — new releases of the artists heard most (Главная), refreshed every 6 h in the background.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote_plus

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import String, cast, func, select
from sqlalchemy.orm import Session

from .. import share, shared
from ..context import App
from ..db.models import Album, IngestItem, Track
from ..db.ops import now_ms
from ..ingest.canon import Canon
from ..ingest.pipeline import (
    ASK_KINDS,
    FALLBACK_TEXT,
    HURRY,
    HURRY_AFTER_MS,
    LATER,
    NET_DOWN,
    OFFER_MS,
    ONLY_SURE,
    STAGE,
    WEB_NAMES,
    YT_BLOCKED,
    _silent,
    drm_url,
    new_item,
)
from ..ingest.worker import UNFINISHED
from ..library import refetch
from ..library.dedup import _title_key, album_key, bare_title, name_key
from ..metadata.http import ApiClient
from ..metadata.sources import Deezer, dz_album_tracks, dz_pic
from ..textio import read_json, write_json
from .deps import get_app, get_session
from .library import query_tracks

router = APIRouter()
log = logging.getLogger("hearth.listen")
DZ = Deezer.BASE
NEW_DAYS = 60  # «new» = released within two months
NEW_TTL_S = 6 * 3600
NEW_V = 6  # raise when the list is made differently: every device makes its own again, nobody clears anything
NEW_RETRY_S = 15 * 60  # some artists got no answer (no network, Deezer busy): again soon, not in 6 h
LIST_AGE_MS = 5 * 3600_000  # an artist's release list; must be under NEW_TTL_S, or the refresh reads its own cache
NEW_ARTISTS = 50  # top artists by affinity checked for new releases (one cached request each)
_new_lock = threading.Lock()
_new_running = threading.Event()


def _api(app: App) -> ApiClient:
    return ApiClient(app.db, app.cfg.user_agent)


def _album_card(d: dict) -> dict:
    return {"deezer_id": d.get("id"), "title": d.get("title", ""),
            "artist": (d.get("artist") or {}).get("name", ""), "cover": dz_pic(d.get("cover_xl") or d.get("cover_big")),
            "cover_small": dz_pic(d.get("cover_medium")), "release_date": d.get("release_date"),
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
        if dz and (not preview or int(dz) not in by_dz):
            # a library track beats a cached one (2026-12-05: a track heard via «Слушать целиком» and then added
            # from another source stayed «не в библиотеке» — the cached copy was found first)
            by_dz[int(dz)] = tid
        if arts and (not preview or (_title_key(title), name_key(arts[0])) not in by_title):
            by_title[(_title_key(title), name_key(arts[0]))] = tid  # a library track beats a cached one
    return by_dz, by_title


def _title_match(s: Session, by_title: dict, title: str, artist: str, dz_id=None, isrc: str | None = None) -> str | None:
    """The library track of the same title and artist — unless it is known to be another release of the song: its
    Deezer id differs and so does the ISRC (owner 2026-12-11: the 17 SEVENTEEN «USB» remix single played and was
    shown as the album's «USB» already in the library)."""
    tid = by_title.get((_title_key(title), name_key(artist)))
    if tid and dz_id:
        t = s.get(Track, tid)
        if (t is not None and t.deezer_id and int(t.deezer_id) != int(dz_id)
                and not (isrc and t.isrc and t.isrc.upper() == isrc.upper())):
            return None
    return tid


@router.get("/deezer/album/credits")
def album_credits(ids: str, app: App = Depends(get_app)) -> dict[str, list[str]]:
    """Everyone a store track names (owner 2026-12-22: an album's tracklist names its main artist only, the feat.
    was lost on an album not in the library). Asked by the page after it is shown, only for the tracks not in the
    library; one cached /track each (30 days) — a new album costs ~0.1 s per track of the Deezer rate, once."""
    want = [int(x) for x in ids.split(",") if x.strip().isdigit()][:100]
    api = _api(app)

    def one(i: int) -> tuple[str, list[str]]:
        d = api.get_json(f"{DZ}/track/{i}") or {}
        names = [c.get("name", "") for c in d.get("contributors") or [] if c.get("name")]
        return str(i), names

    with ThreadPoolExecutor(4) as pool:
        return {k: v for k, v in pool.map(one, want) if v}


@router.get("/deezer/album/{album_id}")
def album(album_id: int, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    # not from the HTTP cache: the 30 s preview links are signed for 15 minutes
    d = _api(app).get_json(f"{DZ}/album/{album_id}", cache=False) or {}
    if not d or "error" in d:
        raise HTTPException(404, "album not found")
    by_dz, by_title = _library_index(s, app.user_id)
    rows = dz_album_tracks(_api(app), d, cache=False)
    ids = []
    tracks = []
    for i, tr in enumerate(rows):
        artist = (tr.get("artist") or {}).get("name", "")
        isrc = tr.get("isrc")
        if not isrc and tr.get("id") not in by_dz and (_title_key(tr.get("title", "")), name_key(artist)) in by_title:
            # the album's tracklist has no ISRC: the same song taken from its single has another Deezer id and was
            # «нет в библиотеке» (owner 2026-12-21: drowsyy «Май» on «Паранойя»). The track itself says (cached)
            isrc = (_api(app).get_json(f"{DZ}/track/{tr['id']}") or {}).get("isrc")
        tid = by_dz.get(tr.get("id")) or _title_match(s, by_title, tr.get("title", ""), artist, tr.get("id"), isrc)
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
    deezer_ids: list[int]  # track ids in the source
    source: str = "deezer"  # deezer | soundcloud | shared (what a friend sent: the ids are keys of hearth/shared.py)
    album_id: int | None = None  # SoundCloud: the set the tracks are from; shared: the list
    # ms, when the album was turned on; sent only while the player is silent and waits for the first id
    asked_at: int | None = None
    track_id: str | None = None  # this library track has no file here: bring it back (one id of the client's own)
    again: bool = False  # «Искать снова»: do not wait for the pause after a search that found nothing


def _pause_ms(it: IngestItem) -> int:
    """How long a search that found nothing stands: a source that was silent may answer soon."""
    why = it.reasons_json or []
    return (1 if NET_DOWN in why else 10 if any(LATER in r for r in why) else 30) * 60_000


def _on_youtube(sources: dict, it: IngestItem) -> dict | None:
    """YouTube turned this address away (mostly a VPN's): where to hear the song there."""
    if YT_BLOCKED not in (it.reasons_json or []):
        return None
    if url := (sources.get("youtube") or {}).get("there"):
        return {"url": url, "there": True}
    c = it.canon_json or {}
    return {"url": "https://music.youtube.com/search?q=" + quote_plus(f"{(c.get('artists') or [''])[0]} {c.get('title') or ''}".strip()), "there": False}


def _why(it: IngestItem) -> dict:
    """Why nothing plays, for the card that says what can be done (owner 2026-12-23: «появляется, пишет, что не нашло, пропадает, что
    дальше — непонятно»). later_s: a source was silent, a new search makes sense in so many seconds (null: all answered)."""
    if it.status not in ("not_found", "failed"):
        return {}
    c = it.candidate_json or {}
    silent = any(LATER in r for r in it.reasons_json or [])
    left = _pause_ms(it) + (it.updated_at or 0) - now_ms()
    return {"why": {"drm_url": drm_url(c.get("tried") or []), "later_s": max(1, round(left / 1000)) if silent else None,
                    "silent": [WEB_NAMES[k] for k in _silent(c.get("sources") or {})],
                    "asked": [WEB_NAMES[k] for k in c.get("sources") or {} if k in WEB_NAMES], "broke": it.status == "failed",
                    "yt": _on_youtube(c.get("sources") or {}, it)}}


def _offer(it: IngestItem | None) -> dict | None:
    """The version waiting for «Включить» / «Пропустить»: the original was not found (pipeline._fallback)."""
    c = (it.candidate_json or {}) if it is not None else {}
    if (it is None or it.status != "review" or not c.get("fallback") or not it.staged_path
            or now_ms() - (it.updated_at or 0) > OFFER_MS or not Path(it.staged_path).exists()):
        return None
    if c.get("down") and now_ms() - (it.updated_at or 0) > RETRY_DOWN_MS:
        return None  # the source that refused may answer now: the original is searched again
    rec = c.get("recording") or {}
    text = f"из «{rec['album']}»" if rec.get("album") else FALLBACK_TEXT[c["fallback"]]
    return {"kind": c["fallback"], "text": text, "source": c.get("source"),
            "title": (c.get("extra") or {}).get("video_title") or c.get("title"), "bitrate": c.get("bitrate"),
            "reasons": it.reasons_json or [], "down": c.get("down")}


RETRY_DOWN_MS = 10 * 60_000  # YouTube's pause after «not a bot» (sources/youtube.py)


@router.post("/listen/prepare")
def prepare(body: Prepare, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """For each Deezer track: the library / cached track if we have it, else a «listen» ingest into the cache.
    Answers at once; call again to see the state ([{deezer_id, track_id, status, reason}])."""
    if body.source == "soundcloud":
        return _prepare_sc(body, request, app, s)
    api = _api(app)
    dz = Deezer(api)
    by_dz, by_title = _library_index(s, app.user_id)
    sent = shared.load(app, body.album_id or 0) if body.source == "shared" else None
    if body.source == "shared" and sent is None:
        raise HTTPException(404, "Этого списка уже нет")
    songs = sent.items() if sent else {}
    unpacked = False
    items = {}
    for it in s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "listen")
                        .order_by(IngestItem.created_at)):
        k = (it.canon_json or {}).get("extra", {}).get("listen_dz")
        if k is not None:
            items[int(k)] = it  # the newest per track
    out, kicked = [], False
    flow = request.app.state.flow

    def told(did: int, it: IngestItem, offer: dict | None) -> dict:
        """Not here yet: what is going on with it."""
        if offer:
            return {"deezer_id": did, "track_id": None, "reason": f"оригинал не нашёлся, есть версия {offer['text']}",
                    **({"status": "not_found"} if app.cfg.listen_fallback == "skip" else {"status": "offer", "offer": offer})}
        reason = "; ".join(it.reasons_json or []) if it.status == "not_found" else it.error
        o = {"deezer_id": did, "track_id": None, "status": it.status, "reason": reason, **_why(it)}
        st = STAGE.get(it.id)
        if st:  # what it is doing now; a long censorship comparison may be cut short («Играть сейчас»)
            o["stage"] = st[1]
            o["hurry"] = st[0] == "compare" and now_ms() - st[2] > HURRY_AFTER_MS and it.id not in HURRY
        elif it.status == "queued":
            worker = request.app.state.ingest
            if did == body.deezer_ids[0]:  # the track the player waits for does not wait behind another task
                worker.rescue(it.id)
            why = worker.waiting_on()
            o["stage"] = f"в очереди: {why}" if why else "в очереди"
        return o

    def again(did: int, tid: str) -> dict:
        """A library track without its file: its own file back, or the song searched for (library/refetch.py)."""
        nonlocal kicked
        it = refetch.last_item(s, app.user_id, tid)
        if it is not None:
            if it.status == "done" and refetch.on_disk(app, s, it.track_id):
                flow.listen.add(it.track_id)
                kind = (it.candidate_json or {}).get("fallback")
                return {"deezer_id": did, "track_id": it.track_id, "status": "ready", "reason": None,
                        "note": FALLBACK_TEXT.get(kind) if kind else None}
            offer = _offer(it)
            # turned on once more = searched once more; a track further in the queue, after half an hour
            since = body.asked_at or now_ms() - 30 * 60_000
            if it.status in UNFINISHED or offer or it.status in ("not_found", "failed") and (it.updated_at or 0) >= since:
                return told(did, it, offer)
        canon = refetch.canon_of(app, s, tid)
        canon.extra["listen_dz"] = did
        new_item(app, canon.query_text, origin="listen", canon=canon)
        kicked = True
        return {"deezer_id": did, "track_id": None, "status": "queued", "reason": None}

    if body.track_id:
        t = s.get(Track, body.track_id)
        if t is None or t.user_id != app.user_id or t.deleted:
            raise HTTPException(404, "track not found")
        out.append({"deezer_id": body.deezer_ids[0], "track_id": t.id, "status": "ready", "reason": None})
    for did in [] if body.track_id else body.deezer_ids[:5]:
        x = songs.get(did)
        if sent and x is None:
            out.append({"deezer_id": did, "track_id": None, "status": "not_found", "reason": "нет в списке"})
            continue
        tid = by_dz.get((x.deezer_id or 0) if x else did)
        it = items.get(did)
        # a version taken while a source refused us (it may have had the asked one): after a while, searched again
        retry = bool(it is not None and (it.candidate_json or {}).get("down") and (it.candidate_json or {}).get("fallback")
                     and now_ms() - (it.updated_at or 0) > RETRY_DOWN_MS)
        if retry and tid is not None and tid == it.track_id:
            tid = None
        if tid is None and it is not None and it.track_id and it.status == "done" and not retry:
            t = s.get(Track, it.track_id)
            tid = it.track_id if t is not None and not t.deleted else None
        # «not found» is not forever (2026-12-05: «Лаллипап» once missed stayed missed): a source may have been down
        # or blocked for a minute — after 30 min the next listen searches again
        why = (it.reasons_json or []) if it is not None else []
        mode = app.cfg.listen_fallback
        wait = _pause_ms(it) if it is not None else 0
        if ONLY_SURE in why and mode != "skip" or body.again:  # found before and thrown away for not being sure: now it is offered
            wait = 0
        offer = _offer(it) if tid is None else None
        if offer and mode == "play" and offer["kind"] not in ASK_KINDS:  # offered before the setting was changed
            done = request.app.state.ingest.ingest.accept(it.id)
            s.expire_all()
            tid, offer = done.track_id, None
        stale = it is not None and it.status == "not_found" and now_ms() - (it.updated_at or 0) >= wait
        # a failure is retried, but not at every poll (2 s): meanwhile the player hears «failed» and steps over it
        # (Windows 2026-12-05: a probe error re-queued the same track for minutes, the album never went on)
        stale = stale or it is not None and it.status == "failed" and (body.again or now_ms() - (it.updated_at or 0) > 10 * 60_000)
        # found before, but its track is gone — evicted from the «Поток» cache (≤ 20 tracks) or deleted (owner
        # 2026-12-06, Windows: N95 «sad» stayed «загружается…» forever: «done» with no track was never searched
        # again); a «review» left by an old version is never answered for a listen either
        stale = stale or it is not None and tid is None and it.status in ("done", "review", "rejected") and offer is None
        if tid is None and x is not None and x.title:
            tid = _title_match(s, by_title, x.title, x.artists[0], x.deezer_id, x.isrc)
            if retry and tid == it.track_id:
                tid = None
        if tid is None and x is not None and x.file is not None and (it is None or stale):
            if unpacked:  # one at a time (a second or so): the first one starts sooner, the player asks again
                out.append({"deezer_id": did, "track_id": None, "status": "queued", "reason": None})
                continue
            tid, unpacked = shared.from_file(app, sent, x, preview=True), True
        if tid is None and (it is None or stale):
            c = dz.track(str(x.deezer_id if x else did)) if x is None or x.deezer_id else None
            if x is not None and (c is not None or x.title):
                if c is not None and not x.title:
                    x = x.model_copy(update={"title": c.title, "artists": c.artists, "isrc": c.isrc, "explicit": c.explicit, "album": c.album,
                                             "year": c.year, "duration_ms": x.duration_ms or c.duration_ms})
                canon = share.canon_of(x, listen_dz=did)
                if c is not None:
                    canon.preview, canon.cover_url = c.preview, c.cover_url
                new_item(app, canon.query_text, origin="listen", canon=canon)
                kicked = True
                out.append({"deezer_id": did, "track_id": None, "status": "queued", "reason": None})
                continue
            if c is None:
                out.append({"deezer_id": did, "track_id": None, "status": "not_found", "reason": "нет в Deezer"})
                continue
            tid = _title_match(s, by_title, c.title, c.artists[0] if c.artists else "", c.source_id, c.isrc)
            if retry and tid == it.track_id:
                tid = None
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
            kind = (it.candidate_json or {}).get("fallback") if it is not None and it.track_id == tid else None
            out.append({"deezer_id": did, "track_id": tid, "status": "ready", "reason": None,
                        "note": FALLBACK_TEXT.get(kind) if kind else None})
            if _recheck(app, s, tid):
                kicked = True
        else:
            out.append(told(did, it, offer))
    for k, o in enumerate(out):  # in the library, but the file is gone from the disk
        t = s.get(Track, o["track_id"]) if o["track_id"] else None
        if t is not None and not t.preview and not refetch.on_disk(app, s, t.id):
            out[k] = again(o["deezer_id"], t.id)
    request.app.state.ingest.player_waits(_first(app, body.deezer_ids[:5], "listen_dz"), body.asked_at)
    if kicked:
        request.app.state.ingest.kick()
    if len(flow.listen) > 12:  # only the album being heard needs protection
        flow.listen = set(list(flow.listen)[-12:])
    ids = [o["track_id"] for o in out if o["track_id"]]
    rows = {t["id"]: t for t in query_tracks(s, app.user_id, (Track.id.in_(ids),), include_preview=True)} if ids else {}
    for o in out:
        o["track"] = rows.get(o["track_id"]) if o["track_id"] else None
    return out


class Hurry(BaseModel):
    deezer_id: int


@router.post("/listen/hurry")
def hurry(body: Hurry, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Играть сейчас»: the censorship comparison of this track stops at the best version found so far; the track is
    left «not checked», so a re-check runs in the background while it plays (_recheck) and replaces a censored file."""
    for it in s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "listen",
                                                 IngestItem.status.in_(("resolving", "searching", "downloading")))):
        if ((it.canon_json or {}).get("extra") or {}).get("listen_dz") == body.deezer_id and it.id in STAGE:
            HURRY.add(it.id)
            return {"ok": True}
    return {"ok": False}


@router.post("/listen/accept")
def accept_offer(body: Hurry, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Включить» a worse version: into the «Поток» cache, like any track heard from an album."""
    its = s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "listen",
                                             IngestItem.status == "review").order_by(IngestItem.created_at.desc()))
    it = next((i for i in its if ((i.canon_json or {}).get("extra") or {}).get("listen_dz") == body.deezer_id), None)
    if _offer(it) is None:
        raise HTTPException(409, "этой версии уже нет, включи трек ещё раз")
    iid = it.id
    s.commit()
    return {"ok": request.app.state.ingest.ingest.accept(iid).status == "done"}


def _recheck(app: App, s: Session, tid: str) -> bool:
    """A track we already have (library or cache) for a song with swear / drug words, its file not compared under the
    current rules: compared again in the background, replaced if it lost words (owner 2026-12-05: «Arguments & Facts»
    played censored — fetched before the rules knew its words). This listen plays the file we have."""
    from ..ingest.pipeline import needs_censor_check, queue_censor_check

    return needs_censor_check(s, tid) and queue_censor_check(app, tid, listen=True) is not None


def _first(app: App, ids: list[int], key: str) -> str | None:
    """The tracks asked for now go first in the ingest queue, the one playing before the ones ahead (owner
    2026-12-05, Windows: a track clicked further down an album waited ~3 min behind the tracks prepared for the
    previous click). The worker takes «listen» items newest first, so the current one gets the latest stamp.
    Returns the unfinished item of the first id, if any."""
    rank = {d: k for k, d in enumerate(ids)}
    base = now_ms()
    first = None
    with app.db.session() as s2:  # its own session: new_item committed in another one
        for it in s2.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "listen",
                                                     IngestItem.status.in_(UNFINISHED))):
            k = (it.canon_json or {}).get("extra", {}).get(key)
            if k is None or int(k) not in rank:
                continue
            if it.status == "queued":
                it.created_at = base - rank[int(k)]
            if int(k) == ids[0]:
                first = it.id
    return first


# ---------------------------------------------------------------- SoundCloud sets

def _sc_items(s: Session, user_id: str, key: str = "sc_id") -> dict[int, IngestItem]:
    """SoundCloud track id -> the newest ingest item that fetched it (album page marks, «Слушать целиком»)."""
    out: dict[int, IngestItem] = {}
    # asked every 2 s while a set plays: only items that carry the key, not the whole ingest history
    for it in s.scalars(select(IngestItem).where(IngestItem.user_id == user_id, IngestItem.origin != "replace",
                                                 cast(IngestItem.canon_json, String).contains(f'"{key}"'))
                        .order_by(IngestItem.created_at)):
        k = ((it.canon_json or {}).get("extra") or {}).get(key)
        if k is not None:
            out[int(k)] = it
    return out


def _sc_set(set_id: int) -> dict:
    from ..ingest.sources import scsets

    try:
        return scsets.get_set(set_id)
    except LookupError:
        raise HTTPException(404, "set not found") from None
    except Exception as e:
        raise HTTPException(502, f"SoundCloud не ответил: {e}"[:200]) from None


def _sc_canon(pl: dict, t: dict, extra: dict) -> Canon:
    from ..ingest.sources import scsets

    owner = (pl.get("user") or {}).get("username", "")
    card = scsets.card(pl)
    year = int(card["release_date"][:4]) if card.get("release_date") else None
    url = t.get("permalink_url") or ""
    return Canon(title=t.get("title") or "", artists=scsets.track_artists(t, owner), duration_ms=int(t.get("duration") or 0),
                 album=pl.get("title"), year=year, cover_url=scsets._art(t.get("artwork_url")) or card["cover"],
                 source="soundcloud",
                 extra={"sc_id": t["id"], "sc_set": pl.get("id"),
                        "direct": {"source": "soundcloud", "id": t["id"], "url": url}, **extra})


def tempo(sc: list[tuple[str, int]], dz: list[tuple[str, int]]) -> float | None:
    """[(title, ms)] of a SoundCloud set and of the store's album → how much faster the set plays (1.06 = 6 %), or
    None: the same speed / not the same album. One track may differ for other reasons; a whole album whose tracks
    are all shorter by a similar share is sped up (Big Baby Tape's own «Dragonborn»: every track 4–8 %)."""
    by = {_title_key(t): d for t, d in dz if d}
    r = sorted(by[k] / d for t, d in sc if d and (k := _title_key(t)) in by)
    if len(r) < 3 or len(r) < len(sc) / 2:
        return None
    mid = r[len(r) // 2]
    if not 0.02 <= abs(mid - 1) <= 0.35:
        return None
    return mid if sum((x - 1) * (mid - 1) > 0 and abs(x - 1) >= 0.015 for x in r) >= 0.8 * len(r) else None


def _altered(app: App, card: dict) -> dict | None:
    """The store's album of a set whose tracks are sped up / slowed: {deezer_id, title, pct}. The set's tracks are
    asked only when the store has an album of that name and artist."""
    from ..ingest.sources import scsets

    title, owner = card["title"], card["artist"]
    m = re.split(r"\s+[-–—]\s+", title, maxsplit=1)  # a re-upload: «Artist - Album (Album)»
    names = [(title, owner)] + ([(re.sub(r"\s*[(\[].*?[)\]]", "", m[1]), m[0])] if len(m) == 2 else [])
    try:
        api = _api(app)
        for t, a in names:
            for d in (api.get_json(f"{DZ}/search/album", {"q": f"{a} {t}", "limit": 12}) or {}).get("data") or []:
                if (album_key(d.get("title", "")) != album_key(t)
                        or name_key((d.get("artist") or {}).get("name", "")) != name_key(a)):
                    continue
                full = api.get_json(f"{DZ}/album/{d['id']}") or {}
                k = tempo([(x.get("title") or "", int(x.get("full_duration") or x.get("duration") or 0))
                           for x in scsets.get_set(card["deezer_id"]).get("tracks") or []],
                          [(x.get("title", ""), (x.get("duration") or 0) * 1000)
                           for x in dz_album_tracks(api, full)])
                return {"deezer_id": d["id"], "title": d["title"], "pct": round((k - 1) * 100)} if k else None
    except Exception as e:  # only a hint: the set opens without it
        log.info("tempo of set %s: %r", card["deezer_id"], e)
    return None


def _set_exclusive(app: App, card: dict) -> bool:
    """A SoundCloud set that is a release (album / EP / single, not someone's playlist) the store has no album of.
    Not a re-upload («BIG BABY TAPE — «DRAGONBORN» [FULL…]» on someone else's account: a dash or slash in the
    title), and the store's album is looked for by its bare title too, under any artist («BANDANA I (with kizaru)»
    is kizaru's there)."""
    title = card.get("title") or ""
    if card.get("record_type") not in ("album", "ep", "single") or not card.get("artist") or re.search(r"\s[-–—/|]\s|[«»]", title):
        return False
    bare = _BRACKETS.sub("", title).strip() or title
    keys = {album_key(title), album_key(bare)}
    try:
        api = _api(app)
        for q in (f"{card['artist']} {bare}", bare):
            for d in (api.get_json(f"{DZ}/search/album", {"q": q, "limit": 12}, max_age_ms=24 * 3600_000) or {}).get("data") or []:
                if album_key(_BRACKETS.sub("", d.get("title", "")).strip() or d.get("title", "")) in keys or album_key(d.get("title", "")) in keys:
                    return False
    except Exception:  # no answer: no mark rather than a wrong one
        return False
    return True


@router.get("/sc/albums")
def sc_albums(q: str, limit: int = 8, app: App = Depends(get_app)):
    from ..ingest.sources import scsets

    if not app.cfg.soundcloud_enabled:
        return []
    try:
        found = scsets.search(q, limit)
        with ThreadPoolExecutor(4) as pool:
            marks = list(pool.map(lambda c: _altered(app, c) if (c["nb_tracks"] or 0) >= 3 else None, found))
            excl = list(pool.map(lambda c: _set_exclusive(app, c), found))
        # sets at the original speed first
        return sorted(({**c, "altered": m, "exclusive": x and m is None, "new": x and m is None and _is_new(c.get("release_date"))} for c, m, x in zip(found, marks, excl, strict=True)),
                      key=lambda c: c["altered"] is not None)
    except Exception as e:
        log.warning("soundcloud set search failed: %r", e)
        return []


@router.get("/releases/cover")
def release_cover(id: int, sc: bool = False, app: App = Depends(get_app)):
    """Asked by the window when the picture it has does not open, or there was none (a release of today). Deezer's answer is
    renewed in the cache too, so the lists get it with their next refresh."""
    from ..ingest.sources import scsets

    try:
        if sc:
            return scsets.art_of(id)
        d = _api(app).get_json(f"{DZ}/album/{id}", max_age_ms=5 * 60_000) or {}
        return {"cover": dz_pic(d.get("cover_xl") or d.get("cover_big")), "cover_small": dz_pic(d.get("cover_medium"))}
    except Exception as e:
        log.info("cover of %s: %r", id, e)
        return {"cover": None, "cover_small": None}


@router.get("/sc/album/{set_id}")
def sc_album(set_id: int, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from ..ingest.sources import scsets

    pl = _sc_set(set_id)
    owner = (pl.get("user") or {}).get("username", "")
    done = {k: it.track_id for k, it in _sc_items(s, app.user_id).items() if it.status == "done" and it.track_id}
    _, by_title = _library_index(s, app.user_id)  # imported from files earlier: by title + artist
    tracks, genres = [], []
    for i, t in enumerate(pl.get("tracks") or []):
        arts = scsets.track_artists(t, owner)
        title = t.get("title") or ""
        tracks.append({"deezer_id": t["id"], "position": i + 1, "title": title, "artists": arts,
                       "duration_ms": int(t.get("duration") or 0), "explicit": None, "preview": None,
                       "track_id": None,
                       "_ids": [x for x in (by_title.get((_title_key(title), name_key(arts[0] if arts else ""))),
                                            done.get(t["id"])) if x]})
    ids = [x for t in tracks for x in t["_ids"]]
    lib = {t["id"]: t for t in query_tracks(s, app.user_id, (Track.id.in_(ids),), include_preview=True)} if ids else {}
    for t in tracks:
        rows = [lib[x] for x in t.pop("_ids") if x in lib]
        row = next((r for r in rows if not r.get("preview")), rows[0] if rows else None)  # the library copy first
        t["track_id"] = row["id"] if row else None  # deleted since
        t["in_library"] = bool(row and not row.get("preview"))
        t["track"] = row
    card = scsets.card(pl)
    return {**card, "altered": _altered(app, card), "artists": [owner] if owner else [], "genres": genres, "tracks": tracks,
            "in_library_count": sum(t["in_library"] for t in tracks)}


class ScAdd(BaseModel):
    album_id: int
    ids: list[int]


@router.post("/sc/add")
def sc_add(body: ScAdd, request: Request, app: App = Depends(get_app)):
    """«Добавить альбом» for a SoundCloud set: each track by its exact link into the library."""
    pl = _sc_set(body.album_id)
    by_id = {t["id"]: t for t in pl.get("tracks") or []}
    out = []
    asked = now_ms()  # one request: in the set's order
    for tid in body.ids:
        t = by_id.get(tid)
        if t is None:
            continue
        canon = _sc_canon(pl, t, {})
        out.append({"id": new_item(app, canon.query_text, origin="search", canon=canon, asked_at=asked), "sc_id": tid})
    request.app.state.ingest.kick()
    return out


@router.get("/sc/tracks")
def sc_tracks(q: str, limit: int = 6, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Поиск» → «На SoundCloud»: single tracks no catalog has (covers, SoundCloud-only songs)."""
    from ..ingest.sources import scsets

    if not app.cfg.soundcloud_enabled or len(q.strip()) < 2:
        return []
    try:
        found = scsets.search_tracks(q.strip(), limit)
    except Exception as e:
        log.warning("soundcloud track search failed: %r", e)
        return []
    done = {k: it.track_id for k, it in _sc_items(s, app.user_id).items() if it.status == "done" and it.track_id}
    _, by_title = _library_index(s, app.user_id)
    for t in found:
        tid = done.get(t["id"]) or by_title.get((_title_key(t["title"]), name_key(t["artists"][0] if t["artists"] else "")))
        row = s.get(Track, tid) if tid else None
        t["track_id"] = tid if row is not None and not row.deleted and not row.preview else None
    api = _api(app)

    def exclusive(t: dict) -> bool:  # the artist's own upload of a song the store does not have
        keys = {name_key(a) for a in t["artists"]}
        try:
            return name_key(t["uploader"]) in keys and not _on_deezer(api, t["artists"], t["title"], t.get("date") or "")
        except Exception:  # Deezer did not answer: no mark rather than a wrong one
            return False
    with ThreadPoolExecutor(4) as pool:
        for t, x in zip(found, list(pool.map(exclusive, found)), strict=True):
            t["exclusive"] = x
            t["new"] = x and _is_new(t.get("date"))
    return found


class ScTrack(BaseModel):
    id: int


@router.post("/sc/track/add")
def sc_track_add(body: ScTrack, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """This very upload into the library (no search among other versions: the user picked it). Heard already (▶, in
    the cache): that file joins the library, nothing is downloaded again."""
    from ..ingest.sources import scsets

    it = _sc_items(s, app.user_id).get(body.id)
    if it is not None and it.status == "done" and it.track_id and (old := s.get(Track, it.track_id)) is not None \
            and not old.deleted and old.preview:
        from ..recs import cache

        cache.promote(app, old.id)
        return {"id": it.id}

    try:
        t = scsets.api(f"tracks/{body.id}")
    except Exception as e:
        raise HTTPException(502, f"SoundCloud не ответил: {e}"[:200]) from None
    if not t or t.get("kind") != "track":
        raise HTTPException(404, "трека больше нет на SoundCloud")
    card = scsets.track_card(t)
    canon = _sc_canon({"user": t.get("user") or {}}, t, {})
    canon.title, canon.artists, canon.album = card["title"], card["artists"], None
    iid = new_item(app, canon.query_text, origin="search", canon=canon)
    request.app.state.ingest.kick()
    return {"id": iid}


class ScListen(ScTrack):
    again: bool = False  # «Ещё раз» after a failure


@router.post("/sc/track/listen")
def sc_track_listen(body: ScListen, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """▶ on a SoundCloud track in «Поиск» (owner 2026-12-22: only «Добавить» was there): like a YouTube video — the
    sound goes to the «Поток» cache and plays, «+ в библиотеку» in the player keeps it. Answers at once; call
    again to see the state: {status: loading|ready|failed, track, reason}."""
    from ..ingest.sources import scsets

    it = _sc_items(s, app.user_id).get(body.id)
    if it is not None and it.status == "done" and it.track_id and (t := s.get(Track, it.track_id)) is not None and not t.deleted:
        request.app.state.flow.listen.add(t.id)  # not evicted while it plays
        rows = query_tracks(s, app.user_id, (Track.id == t.id,), include_preview=True)
        return {"status": "ready", "track": rows[0] if rows else None, "reason": None}
    if it is not None and it.status in UNFINISHED:
        return {"status": "loading", "track": None, "reason": None}
    if it is not None and not body.again and it.origin == "listen" and it.status != "done":
        why = (it.reasons_json or [None])[0] or it.error or "SoundCloud не отдал звук"
        if "DRM" in why:
            why = "трек защищён от скачивания (DRM), слушать можно только на SoundCloud"
        return {"status": "failed", "track": None, "reason": why}
    try:
        t = scsets.api(f"tracks/{body.id}")
    except Exception as e:
        return {"status": "failed", "track": None, "reason": f"SoundCloud не ответил: {e}"[:200]}
    if not t or t.get("kind") != "track":
        return {"status": "failed", "track": None, "reason": "трека больше нет на SoundCloud"}
    card = scsets.track_card(t)
    canon = _sc_canon({"user": t.get("user") or {}}, t, {})
    canon.title, canon.artists, canon.album = card["title"], card["artists"], None
    new_item(app, canon.query_text, origin="listen", canon=canon)
    request.app.state.ingest.kick()
    return {"status": "loading", "track": None, "reason": None}


def _yt_mark(s: Session, user_id: str, found: list[dict]) -> list[dict]:
    """track_id on each video card: the library track it became (by the video, else by title + author)."""
    done: dict[str, str] = {}
    for it in s.scalars(select(IngestItem).where(IngestItem.user_id == user_id, IngestItem.status == "done",
                                                 cast(IngestItem.canon_json, String).contains('"yt_id"'))):
        k = ((it.canon_json or {}).get("extra") or {}).get("yt_id")
        if k and it.track_id:
            done[str(k)] = it.track_id
    _, by_title = _library_index(s, user_id)
    for t in found:
        tid = done.get(t["id"]) or by_title.get((_title_key(t["title"]), name_key(t["artists"][0] if t["artists"] else "")))
        row = s.get(Track, tid) if tid else None
        t["track_id"] = tid if row is not None and not row.deleted and not row.preview else None
    return found


_YT_CHANNELS: dict[str, tuple[float, dict]] = {}
YT_CHANNEL_TTL_S = 3600


def _yt_channel(app: App, ref: str, q: str = "") -> dict:
    """The channel's songs, kept for an hour (a listing is one YouTube request, 2–5 s). `q`: its own search, not kept."""
    from ..ingest.sources.youtube import YouTubeMusic

    if q:
        return YouTubeMusic(app.cfg.youtube_enabled).channel(ref, 30, q)
    hit = _YT_CHANNELS.get(ref)
    if hit and time.monotonic() - hit[0] < YT_CHANNEL_TTL_S:
        return hit[1]
    ch = YouTubeMusic(app.cfg.youtube_enabled).channel(ref)
    _YT_CHANNELS[ref] = _YT_CHANNELS[ch["id"]] = (time.monotonic(), ch)
    return ch


def _yt_error(e: Exception) -> str:
    from ..ingest.sources.youtube import YouTubeBlocked

    if isinstance(e, YouTubeBlocked):
        return str(e)
    if isinstance(e, ValueError):
        return "это не ссылка на канал YouTube"
    log.warning("youtube failed: %r", e)
    return "YouTube не ответил"


@router.get("/yt/tracks")
def yt_tracks(q: str, limit: int = 8, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Поиск» → «Видео с YouTube»: plain YouTube uploads (not YouTube Music), for songs no catalog has. A channel
    link or an @handle: that author's songs (YouTube's own search does not find small authors by their nick)."""
    from ..ingest.sources.youtube import CHANNEL_URL, YouTubeMusic

    q = q.strip()
    if len(q) < 2 or not app.cfg.youtube_enabled:
        return {"items": [], "channel": None, "error": None}
    try:
        if re.fullmatch(r"@[\w.\-]{3,40}", q) or CHANNEL_URL.search(q):
            ch = _yt_channel(app, q)
            return {"items": _yt_mark(s, app.user_id, [dict(x) for x in ch["items"]]),
                    "channel": {k: ch[k] for k in ("id", "name", "handle", "followers")}, "error": None}
        found = YouTubeMusic(app.cfg.youtube_enabled).search_videos(q, limit)
    except Exception as e:
        return {"items": [], "channel": None, "error": _yt_error(e)}
    return {"items": _yt_mark(s, app.user_id, found), "channel": None, "author": _yt_author(q, found), "error": None}


def _yt_author(q: str, found: list[dict]) -> dict | None:
    """The query is the very nick of who uploaded one of the videos found («Eclypse_me»): their page is offered. Only
    the exact nick — a search for channels gives namesakes."""
    key = name_key(q)
    for t in found:
        if key and t.get("channel_id") and name_key(t.get("uploader") or "") == key:
            return {"id": t["channel_id"], "name": t["uploader"], "handle": None, "followers": None}
    return None


@router.get("/yt/channel/{ref}")
def yt_channel(ref: str, q: str = "", app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """A YouTube author's page: {id, name, handle, followers, items, artist} — `artist`: the library artist it is.
    `q`: search the channel's videos (the page itself lists only the newest ones)."""
    try:
        ch = _yt_channel(app, ref, q.strip())
    except Exception as e:
        raise HTTPException(502, _yt_error(e)) from None
    items = _yt_mark(s, app.user_id, [dict(x) for x in ch["items"]])
    return {**{k: ch[k] for k in ("id", "name", "handle", "followers")}, "items": items, "artist": _yt_artist(s, app.user_id, ch)}


def _yt_artist(s: Session, user_id: str, ch: dict) -> str | None:
    """How the library writes this channel's author, if it has tracks of it."""
    key = name_key(ch.get("name") or "")
    for arts in s.scalars(select(Track.artists_json).where(Track.user_id == user_id, Track.deleted.is_(False),
                                                           Track.preview.is_(False))):
        for a in arts or []:
            if key and name_key(a) == key:
                return a
    return None


def yt_author_channel(app: App, s: Session, name: str) -> str | None:
    """The channel of a library artist who is a YouTube author (a video of theirs was added or heard), else None:
    ordinary artists get no YouTube section (owner 2026-12-18). Known from (1) the track itself (match_note, synced),
    (2) this device's ingest items, (3) for a track added before (1) existed — a hand-picked link has no Deezer id
    and no match note — one search by its title: a video of a channel with the artist's very name."""
    key = name_key(name)
    if not key:
        return None
    seen: Counter = Counter()
    bare: list[str] = []  # titles of the artist's tracks that look hand-picked from a link
    any_store = False
    for t in s.scalars(select(Track).where(Track.user_id == app.user_id, Track.deleted.is_(False))):
        if not any(name_key(a) == key for a in t.artists_json or []):
            continue
        try:
            note = json.loads(t.match_note) if t.match_note else None
        except ValueError:
            note = None
        if isinstance(note, dict) and note.get("source") == "youtube" and note.get("yt_channel"):
            seen[note["yt_channel"]] += 1
        elif t.deezer_id or t.isrc or (t.match_status or "") != "auto":
            any_store = True  # a store track: an ordinary artist
        elif not t.match_note:
            bare.append(t.title)
    for it in s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id,
                                                 cast(IngestItem.canon_json, String).contains('"yt_channel"'))):
        c = it.canon_json or {}
        if any(name_key(a) == key for a in c.get("artists") or []):
            seen[(c.get("extra") or {}).get("yt_channel")] += 1
    seen.pop(None, None)
    if seen:
        return seen.most_common(1)[0][0]
    if any_store or not bare:
        return None
    path = app.cfg.data_dir / "reports" / "yt_channels.json"
    try:
        known = read_json(path) if path.exists() else {}
    except (OSError, ValueError):
        known = {}
    if key in known:
        return known[key] or None
    from ..ingest.sources.youtube import YouTubeMusic

    found = None
    for title in bare[:2]:
        try:
            for c in YouTubeMusic(app.cfg.youtube_enabled).search_videos(f"{name} {title}", 10):
                if c.get("channel_id") and name_key(c["uploader"]) == key:
                    found = c["channel_id"]
                    break
        except Exception:
            return None  # not answered: asked again next time
        if found:
            break
    known[key] = found or ""
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json(path, known)
    return found


@router.get("/artists/{name}/youtube")
def artist_youtube(name: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«На YouTube» on the page of an artist who is a YouTube author: the channel's other songs. {channel: null} for
    everybody else."""
    ch_id = yt_author_channel(app, s, name)
    if not ch_id:
        return {"channel": None, "items": [], "error": None}
    try:
        ch = _yt_channel(app, ch_id)
    except Exception as e:
        return {"channel": {"id": ch_id, "name": name, "handle": None, "followers": None}, "items": [], "error": _yt_error(e)}
    # a re-upload renamed to the real artist (owner 2026-12-22: jost's channel on Пошлая Молли's page): only a
    # channel that carries the artist's name is theirs
    key, names = name_key(name), [name_key(ch.get("name") or ""), name_key((ch.get("handle") or "").lstrip("@"))]
    if not any(n and (key in n or n in key) for n in names):
        return {"channel": None, "items": [], "error": None}
    return {"channel": {k: ch[k] for k in ("id", "name", "handle", "followers")},
            "items": _yt_mark(s, app.user_id, [dict(x) for x in ch["items"]]), "error": None}


class YtTrack(BaseModel):
    id: str
    title: str
    artists: list[str]
    duration_ms: int = 0
    cover: str | None = None
    channel_id: str | None = None


def _yt_canon(body: YtTrack) -> Canon:
    if not re.fullmatch(r"[\w-]{6,20}", body.id):
        raise HTTPException(400, "не похоже на ссылку YouTube")
    url = f"https://www.youtube.com/watch?v={body.id}"
    return Canon(title=body.title or body.id, artists=[a for a in body.artists if a] or ["YouTube"],
                 duration_ms=max(0, body.duration_ms), source="youtube",
                 cover_url=f"https://i.ytimg.com/vi/{body.id}/maxresdefault.jpg",
                 extra={"yt_id": body.id, "direct": {"source": "youtube", "id": body.id, "url": url},
                        **({"yt_channel": body.channel_id} if body.channel_id else {})})


def _yt_items(s: Session, user_id: str, yt_id: str) -> list[IngestItem]:
    """Ingest items that fetched this video, newest first."""
    its = s.scalars(select(IngestItem).where(IngestItem.user_id == user_id,
                                             cast(IngestItem.canon_json, String).contains(yt_id))
                    .order_by(IngestItem.created_at.desc())).all()
    return [it for it in its if ((it.canon_json or {}).get("extra") or {}).get("yt_id") == yt_id]


def _yt_track(s: Session, user_id: str, its: list[IngestItem]) -> Track | None:
    for it in its:
        if it.status == "done" and it.track_id and (t := s.get(Track, it.track_id)) is not None and not t.deleted:
            return t
    return None


@router.post("/yt/track/add")
def yt_track_add(body: YtTrack, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """This very video's sound into the library (the user picked it: nothing else is searched or compared). Heard
    already (▶, in the cache): that file joins the library, nothing is downloaded again."""
    canon = _yt_canon(body)
    its = _yt_items(s, app.user_id, body.id)
    t = _yt_track(s, app.user_id, its)
    if t is not None and t.preview:
        from ..recs import cache

        cache.promote(app, t.id)
        return {"id": next(it.id for it in its if it.track_id == t.id)}
    iid = new_item(app, canon.query_text, origin="search", canon=canon)
    request.app.state.ingest.kick()
    return {"id": iid}


class YtListen(YtTrack):
    again: bool = False  # «Ещё раз» after a failure


@router.post("/yt/listen")
def yt_listen(body: YtListen, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """▶ on a YouTube video: its sound into the «Поток» cache (not the library) and played; «+ в библиотеку» in the
    player keeps it. Answers at once; call again to see the state: {status: loading|ready|failed, track, reason}."""
    canon = _yt_canon(body)
    its = _yt_items(s, app.user_id, body.id)
    t = _yt_track(s, app.user_id, its)
    if t is not None:
        request.app.state.flow.listen.add(t.id)  # not evicted while it plays
        rows = query_tracks(s, app.user_id, (Track.id == t.id,), include_preview=True)
        return {"status": "ready", "track": rows[0] if rows else None, "reason": None}
    last = its[0] if its else None
    if last is not None and last.status in UNFINISHED:
        return {"status": "loading", "track": None, "reason": None}
    if last is not None and not body.again and last.origin == "listen":
        why = (last.reasons_json or [None])[0] or ("YouTube не отдал звук" if last.status == "failed" else "не скачалось")
        return {"status": "failed", "track": None, "reason": why}
    new_item(app, canon.query_text, origin="listen", canon=canon)
    request.app.state.ingest.kick()
    return {"status": "loading", "track": None, "reason": None}


def _prepare_sc(body: Prepare, request: Request, app: App, s: Session) -> list[dict]:
    if body.album_id is None:
        raise HTTPException(400, "album_id is required for SoundCloud")
    pl = _sc_set(body.album_id)
    by_id = {t["id"]: t for t in pl.get("tracks") or []}
    items = _sc_items(s, app.user_id)
    _, by_title = _library_index(s, app.user_id)
    owner = (pl.get("user") or {}).get("username", "")
    flow = request.app.state.flow
    out, kicked = [], False
    for sid in body.deezer_ids[:5]:
        it = items.get(sid)
        tid = None
        if (t := by_id.get(sid)) is not None:
            from ..ingest.sources import scsets

            arts = scsets.track_artists(t, owner)
            tid = by_title.get((_title_key(t.get("title") or ""), name_key(arts[0] if arts else "")))
        if it is not None and it.status == "done" and it.track_id:
            t = s.get(Track, it.track_id)
            tid = it.track_id if t is not None and not t.deleted else None
        again = it is not None and (it.status in ("done", "rejected")
                                    or it.status == "failed" and (body.again or now_ms() - (it.updated_at or 0) > 10 * 60_000)
                                    or it.status == "not_found" and (body.again or now_ms() - (it.updated_at or 0) >= _pause_ms(it)))
        if tid is None and (it is None or again):
            if t is None:
                out.append({"deezer_id": sid, "track_id": None, "status": "not_found", "reason": "нет в сете"})
                continue
            canon = _sc_canon(pl, t, {"listen_sc": sid})
            new_item(app, canon.query_text, origin="listen", canon=canon)
            kicked = True
            out.append({"deezer_id": sid, "track_id": None, "status": "queued", "reason": None})
            continue
        if tid is not None:
            flow.listen.add(tid)
            out.append({"deezer_id": sid, "track_id": tid, "status": "ready", "reason": None})
            if _recheck(app, s, tid):
                kicked = True
        else:
            reason = "; ".join(it.reasons_json or []) if it.status == "not_found" else it.error
            out.append({"deezer_id": sid, "track_id": None, "status": it.status, "reason": reason, **_why(it)})
    request.app.state.ingest.player_waits(_first(app, body.deezer_ids[:5], "listen_sc"), body.asked_at)
    if kicked:
        request.app.state.ingest.kick()
    if len(flow.listen) > 12:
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
    for a in (api.get_json(f"{DZ}/search/artist", {"q": name, "limit": 5}, max_age_ms=24 * 3600_000) or {}).get("data") or []:
        if name_key(a.get("name", "")) == key:
            return a["id"]
    return None


def _owned_albums(s: Session, user_id: str) -> dict[tuple[str, str], int]:
    """(album key, artist key) -> library tracks of it, for every library album, plus single-track «albums» by
    track title. Real library tracks only: an album heard through the «Поток» cache (preview rows) is not owned."""
    out: Counter = Counter()
    counts = Counter(a for (a,) in s.execute(select(Track.album_id).where(
        Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False))) if a)
    for aid, title, arts in s.execute(select(Album.id, Album.title, Album.artists_json).where(
            Album.user_id == user_id, Album.deleted.is_(False), Album.id.in_(list(counts)))):
        for a in arts or []:
            k = (album_key(title), name_key(a))
            out[k] = max(out[k], counts[aid])
    on: dict[str, Counter] = defaultdict(Counter)
    for title, arts, aid in s.execute(select(Track.title, Track.artists_json, Track.album_id).where(
            Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False))):
        for a in {name_key(a) for a in arts or []}:
            out[(album_key(title), a)] = max(out[(album_key(title), a)], 1)
            on[aid][a] += 1
    # a joint album is kept under its first artist only: it is also owned by whoever is on every track (owner
    # 2026-12-08: «Twilight Duo» of Shiny Ruby & Lxner was «нет в библиотеке» at Lxner)
    for aid, title in s.execute(select(Album.id, Album.title).where(Album.id.in_([a for a in counts if counts[a] > 1]))):
        for a, n in on[aid].items():
            if n == counts[aid]:
                out[(album_key(title), a)] = max(out[(album_key(title), a)], n)
    return dict(out)


NAMESAKE_VARIOUS = 5  # a release of this many artists where the artist is not the main one: someone's compilation
NAMESAKE_LONG = 20  # a 20+ track album on a label and in a genre never seen with the artist (sleep / mood music)


def _label_words(label: str | None) -> set[str]:
    return {w for w in re.split(r"[^\w]+", (label or "").lower()) if len(w) > 2 and w not in {"records", "music", "the", "under", "exclusive", "license", "inc", "ltd", "llc"}}


def _mark_namesakes(app: App, api: ApiClient, cards: list[dict], aid: int, only: list[dict] | None = None) -> None:
    """Deezer glues namesakes onto one artist id (owner 2026-12-21, drowsyy: «Shea Butter Cup», «Radio Beds»,
    «Sodden Superstar» are sleep-music compilations of 8–11 artists, «Tiredness» / «Sleepy Nights» a sleep label).
    A release is `suspect` (folded on the artist page, left out of new releases; never hidden by itself):
    * a compilation: ≥ NAMESAKE_VARIOUS artists and the album's main artist is someone else, or
      and none of the others is in the library (a posse cut with known names is a real feature), or
    * a long album (≥ NAMESAKE_LONG) whose label words and genre were never seen on the artist's releases in the
      library (label + genre alone flagged White Punk, Рэйчи, ICELOWSIDE singles: artists change labels).
    Needs evidence: at least two owned releases with a label. «Это его» (hidden = 0) clears it for good."""
    from ..library.hidden import confirmed_dz

    mine = [c for c in cards if c.get("in_library") and c.get("source") != "soundcloud"][:12]
    todo = [c for c in (only if only is not None else cards)
            if not c.get("in_library") and not c.get("hidden") and c.get("source") != "soundcloud"][:40]
    if not todo:
        return
    with ThreadPoolExecutor(6) as pool:
        full = dict(zip([c["deezer_id"] for c in mine + todo],
                        pool.map(lambda c: api.get_json(f"{DZ}/album/{c['deezer_id']}") or {}, mine + todo), strict=True))
    labels, genres = set(), set()
    for c in mine:
        d = full.get(c["deezer_id"]) or {}
        if d.get("label"):
            labels.add(frozenset(_label_words(d["label"])))
        if (d.get("genre_id") or -1) > 0:
            genres.add(d["genre_id"])
    known = set().union(*labels) if labels else set()
    sure = confirmed_dz(app)
    with app.db.session() as s:
        lib_artists = {name_key(a) for (arts,) in s.execute(select(Track.artists_json).where(
            Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False))) for a in arts or []}
    for c in todo:
        if c["deezer_id"] in sure:
            continue
        d = full.get(c["deezer_id"]) or {}
        people = {x.get("id"): x.get("name", "") for x in d.get("contributors") or []}
        others = {name_key(n) for i, n in people.items() if i != aid}
        if (len(people) >= NAMESAKE_VARIOUS and (d.get("nb_tracks") or 0) >= NAMESAKE_VARIOUS  # one track of five: a posse cut (CALLMYDD «SO AWFUL»)
                and (d.get("artist") or {}).get("id") != aid
                and not (others & lib_artists)):  # a posse cut with someone the user knows is a real feature
            c["suspect"] = f"сборник {len(people)} незнакомых исполнителей, лейбл {d.get('label') or '—'}"
        elif (len(labels) >= 2 and (d.get("nb_tracks") or 0) >= NAMESAKE_LONG and d.get("label")
              and not (_label_words(d["label"]) & known) and (d.get("genre_id") or -1) > 0 and d["genre_id"] not in genres):
            c["suspect"] = f"{d['nb_tracks']} треков, лейбл {d['label']} и жанр не встречались у его релизов в библиотеке"


def releases_of(app: App, name: str, owned: set | None = None, api: ApiClient | None = None,
                namesakes: str = "all") -> list[dict]:
    """`namesakes`: "all" checks every release not in the library (the artist page), "new" only new ones (the
    new-releases job runs over 50 artists: a request per release each would be too many)."""
    api = api or _api(app)
    aid = _artist_id(app, api, name)
    if not aid:
        return []
    if owned is None:
        with app.db.session() as s:
            owned = _owned_albums(s, app.user_id)
    owned = owned if isinstance(owned, dict) else {k: 1 for k in owned}
    res = api.get_json(f"{DZ}/artist/{aid}/albums", {"limit": 100}, max_age_ms=LIST_AGE_MS) or {}
    data = list(res.get("data") or [])
    # Deezer's artist list misses releases (owner 2026-12-05: Pharaoh «10:13», PHREQUENCY, PHILARMONIA are not in
    # /artist/…/albums): an album search by name adds those credited to the same artist id. The search has no
    # release date: the album itself is asked (cached; a few per artist)
    have_ids = {d.get("id") for d in data}
    have_titles = {(album_key(d.get("title", "")), d.get("record_type")) for d in data}
    found = api.get_json(f"{DZ}/search/album", {"q": name, "limit": 100}, max_age_ms=24 * 3600_000) or {}  # «artist:» is not understood here
    for d in found.get("data") or []:
        if (d.get("artist") or {}).get("id") != aid or d.get("id") in have_ids:
            continue
        if (album_key(d.get("title", "")), d.get("record_type")) in have_titles:  # another edition of a listed one
            continue
        full = api.get_json(f"{DZ}/album/{d['id']}") or {}
        if full.get("id"):
            data.append({**d, **{k: full.get(k) for k in ("release_date", "nb_tracks", "cover_xl", "cover_big",
                                                           "cover_medium", "record_type")}})
            have_ids.add(d["id"])
            have_titles.add((album_key(d.get("title", "")), d.get("record_type")))
    from ..library.hidden import hidden_dz

    hidden = hidden_dz(app)
    key = name_key(name)
    today = time.strftime("%Y-%m-%d")
    cutoff = time.strftime("%Y-%m-%d", time.localtime(time.time() - NEW_DAYS * 86_400))
    out = []
    for d in data:
        card = _album_card(d)
        card["artist"] = card["artist"] or name
        have = owned.get((album_key(card["title"]), key), 0)
        card["in_library"] = have > 0
        # some tracks of it, not all (owner 2026-12-05: half-downloaded albums looked complete)
        card["owned_count"] = have
        if have and not card.get("nb_tracks"):  # the artist's album list has no track count: ask the album (cached)
            card["nb_tracks"] = (api.get_json(f"{DZ}/album/{card['deezer_id']}") or {}).get("nb_tracks")
        card["partial"] = bool(have and card.get("nb_tracks") and have < card["nb_tracks"])
        rd = card.get("release_date") or ""
        card["new"] = cutoff <= rd <= today
        # «не этого исполнителя»: the page shows it under «Скрытые», new releases leave it out
        card["hidden"] = (card.get("source") != "soundcloud") and card["deezer_id"] in hidden
        out.append(card)
    out.sort(key=lambda c: c.get("release_date") or "", reverse=True)
    try:
        _mark_namesakes(app, api, out, aid, [c for c in out if c["new"]] if namesakes == "new" else None)
    except Exception as e:  # no answer from Deezer: shown as before
        log.info("namesakes %s: %r", name, e)
    return _drop_absorbed(api, out)


def _plus_months(d: str, n: int) -> str:
    try:
        y, m = int(d[:4]), int(d[5:7]) + n
        return f"{y + (m - 1) // 12:04d}-{(m - 1) % 12 + 1:02d}{d[7:]}"
    except ValueError:
        return d


def _drop_absorbed(api: ApiClient, cards: list[dict]) -> list[dict]:
    """Singles whose song is on an album / EP of the same day or later are not separate releases (owner
    2026-12-05: «КОД ГИАС» next to «Любовь и Ракеты, Ч.1»). Tracklists only of albums that come after a single
    (cached requests)."""
    singles = [c for c in cards if c.get("record_type") == "single"]
    if not singles:
        return cards
    dates = sorted(c.get("release_date") or "" for c in singles)

    def after_a_single(rd: str) -> bool:  # an album comes out within ~18 months after its singles
        return any(d <= rd <= _plus_months(d, 18) for d in dates)
    titles: set[str] = set()
    for c in cards:
        if c.get("record_type") == "single" or not after_a_single(c.get("release_date") or ""):
            continue
        d = api.get_json(f"{DZ}/album/{c['deezer_id']}") or {}
        for t in dz_album_tracks(api, d):
            titles.add(f"{c.get('release_date') or ''}|{_title_key(t.get('title', ''))}")

    def absorbed(c: dict) -> bool:
        k = _title_key(c.get("title", ""))
        rd = c.get("release_date") or ""
        return any(t.split("|", 1)[1] == k and t.split("|", 1)[0] >= rd for t in titles)
    return [c for c in cards if not (c.get("record_type") == "single" and absorbed(c))]


@router.get("/artists/{name}/releases")
def artist_releases(name: str, app: App = Depends(get_app)):
    return releases_of(app, name)


def _new_path(app: App):
    return app.cfg.data_dir / "reports" / "new_releases.json"


# ---------------------------------------------------------------- SoundCloud-only releases (owner 2026-12-12)

SC_USER_DAYS = 7  # which account is the artist's: asked again weekly
_BRACKETS = re.compile(r"\s*[(\[][^)\]]*[)\]]")
_SC_NOISE = re.compile(r"\s+(?:\(?prod\.?\s.*|\+\s.*|/.*|\(?(?:ft|feat)\.?\s.*)$", re.I)  # «Люби prod runawway», «Hello + mertcaet», «Зайка! Remix ft. MERTCAET»
_SC_BARE = re.compile(r"\s+(?:remix|rmx|version|edit)\s*$", re.I)  # «Зайка! Remix» is «Зайка! (Remix)» in the store


def _sc_key(title: str) -> str:
    """Loose on purpose: «Jealous (Зависть)» here is «Jealous» in the store. Missing a SoundCloud-only remix is
    better than showing a store release as one."""
    t = _SC_BARE.sub("", _SC_NOISE.sub("", title))
    return name_key(_BRACKETS.sub("", t)) or _title_key(t) or _title_key(title)


def _sc_known(s: Session, user_id: str) -> tuple[set[str], set[int]]:
    """Account permalinks tracks were already taken from, and the SoundCloud ids of those that are in the library.
    Heard only (owner 2026-12-14, LXNER «бесишь»: played from «Новые релизы», gone from the list at its next
    refresh): a «Поток»-cache track is not owned — its account still counts as evidence."""
    links, ids = set(), set()
    items = {sid: it for sid, it in _sc_items(s, user_id).items() if it.status == "done"}
    owned = set(s.scalars(select(Track.id).where(
        Track.id.in_([it.track_id for it in items.values() if it.track_id]),
        Track.deleted.is_(False), Track.preview.is_(False))))
    for sid, it in items.items():
        if it.track_id in owned:
            ids.add(sid)
        url = (((it.canon_json or {}).get("extra") or {}).get("direct") or {}).get("url") or ""
        m = re.match(r"https?://(?:www\.|m\.)?soundcloud\.com/([^/?#]+)/", url)
        if m:
            links.add(m.group(1).lower())
    return links, ids


def _sc_account(app: App, name: str, k: str, lib: set[str], links: set[str], cache: dict) -> tuple[int | None, list[dict]]:
    """The artist's own SoundCloud account and its uploads. Only on evidence (a false account is worse than none):
    the library already has a track from it, or one of its uploads is a song of this artist in the library.
    Namesakes are many (three «17 SEVENTEEN» accounts)."""
    from ..ingest.sources import scsets

    hit = cache.get(k)
    if hit and time.time() - hit.get("at", 0) < SC_USER_DAYS * 86_400:
        return (hit["uid"], scsets.uploads(hit["uid"])) if hit.get("uid") else (None, [])
    found = [u for u in scsets.users(name) if name_key(u.get("username") or "") == k
             or (u.get("permalink") or "").lower() in links]
    found.sort(key=lambda u: ((u.get("permalink") or "").lower() not in links, -(u.get("followers_count") or 0)))
    uid, ups = None, []
    for u in found[:3]:
        got = scsets.uploads(u["id"]) if u.get("track_count") else []
        if (u.get("permalink") or "").lower() in links or any(_sc_key(scsets.track_card(t)["title"]) in lib for t in got):
            uid, ups = u["id"], got
            break
    cache[k] = {"uid": uid, "at": time.time()}
    return uid, ups


def _days_apart(a: str, b: str) -> int:
    try:
        return abs((time.mktime(time.strptime(a[:10], "%Y-%m-%d")) - time.mktime(time.strptime(b[:10], "%Y-%m-%d"))) // 86_400)
    except ValueError:
        return 10**6


def _typo_of(key: str, date: str, dz_dated: list[tuple[str, str]]) -> bool:
    """The store's release of the same days under a title a letter or two apart (suziksss «ЗАПОМИЛОСЬ» on
    SoundCloud, «ЗАПОМНИЛОСЬ» in Deezer, both 2025-02-14)."""
    from difflib import SequenceMatcher

    digits = re.sub(r"\D", "", key)  # «… 2» is the next one, not a typo
    return len(key) >= 4 and any(
        _days_apart(date, d) <= 3 and re.sub(r"\D", "", k) == digits and SequenceMatcher(None, key, k).ratio() >= 0.85
        for d, k in dz_dated if k)


def _is_new(date: str | None) -> bool:
    return bool(date) and date[:10] >= time.strftime("%Y-%m-%d", time.localtime(time.time() - NEW_DAYS * 86_400))


def _on_deezer(api: ApiClient, artists: list[str], title: str, date: str = "") -> bool:
    """The store has this song by one of its artists — first artist or any other on the track (a duet is listed
    under its first artist there, spelled its own way: «Stantsia metro Gorkovskaya»; «Kriminal Krug 3.0» is
    katanaban's alone there). A long title out in the store within a month of the upload is that release too."""
    keys = {name_key(a) for a in artists}
    want = _sc_key(title)
    bare = _BRACKETS.sub("", _SC_NOISE.sub("", title)).strip()
    asked = 0
    for q in (f"{artists[0]} {bare}", bare):
        for d in (api.get_json(f"{DZ}/search/track", {"q": q, "limit": 10}, max_age_ms=24 * 3600_000) or {}).get("data") or []:
            if _sc_key(d.get("title", "")) != want:
                continue
            if name_key((d.get("artist") or {}).get("name", "")) in keys:
                return True
            if asked < 5:
                asked += 1
                full = api.get_json(f"{DZ}/track/{d['id']}", max_age_ms=24 * 3600_000) or {}
                if {name_key(c.get("name", "")) for c in full.get("contributors") or []} & keys:
                    return True
                if len(want) >= 10 and date and _days_apart(date, full.get("release_date") or "") <= 30:
                    return True
    return False


def sc_releases(app: App, api: ApiClient, name: str, k: str, dz_titles: set[str], lib: set[str], links: set[str],
                sc_ids: set[int], cache: dict, days: int | None = NEW_DAYS, owned_too: bool = False,
                ups: list[dict] | None = None, dz_dated: list[tuple[str, str]] = ()) -> list[dict]:
    """What the artist put out only on SoundCloud: their own sets and single uploads that the store (Deezer) does
    not have. «Новые релизы»: of the last `days`, and not in the library. The artist page (`days=None`,
    `owned_too`): all of them, each marked `in_library`. `ups`: the account's uploads already fetched (more of them).
    `dz_dated`: (release date, title key) of the store's songs, for titles misspelt on one side."""
    from ..ingest.sources import scsets

    uid, got = _sc_account(app, name, k, lib, links, cache)
    if not uid:
        return []
    ups = got if ups is None else ups
    today = time.strftime("%Y-%m-%d")
    cutoff = time.strftime("%Y-%m-%d", time.localtime(time.time() - days * 86_400)) if days else ""
    fresh = lambda x: cutoff <= scsets.date_of(x) <= today if days else True  # noqa: E731

    def mine(t: dict) -> bool:  # the artist's own song (not a re-upload account's) that the store does not have
        c = scsets.track_card(t)
        title = c["title"]
        return (k in {name_key(a) for a in c["artists"]} and _sc_key(title) not in dz_titles
                and not _typo_of(_sc_key(title), scsets.date_of(t), dz_dated)
                and not _on_deezer(api, [name, *c["artists"]], title, scsets.date_of(t)))

    def owned(t: dict) -> bool:
        return t["id"] in sc_ids or _sc_key(scsets.track_card(t)["title"]) in lib

    out, in_sets = [], set()
    for pl in scsets.sets_of(uid, 50 if not days else 20) if any(fresh(t) for t in ups) or not days else []:
        tracks = pl.get("tracks") or []
        in_sets |= {t["id"] for t in tracks}
        if not fresh(pl) or album_key(pl.get("title", "")) in dz_titles:
            continue
        full = [t for t in tracks if t.get("title")][:3]  # the first few come in full: enough to know the release
        if not full or not all(mine(t) for t in full):
            continue
        have = all(owned(t) for t in full)
        if owned_too or not any(owned(t) for t in full):
            out.append({**scsets.card(pl), "in_library": have})
    for t in ups:
        if fresh(t) and t["id"] not in in_sets and scsets.playable(t) and mine(t):
            have = owned(t)
            if owned_too or not have:
                out.append({**scsets.one_card(t), "in_library": have})
    return out


# ---------------------------------------------------------------- the artist page: «Только на SoundCloud»

SC_EXCL_TTL_S = 24 * 3600
SC_EXCL_V = 2
SC_ALL_UPLOADS = 200  # all-time: the account's newest 200 uploads
_excl_running: set[str] = set()
_excl_lock = threading.Lock()


def _excl_path(app: App) -> Path:
    return app.cfg.data_dir / "reports" / "sc_exclusives.json"


def artist_exclusives(app: App, name: str) -> list[dict]:
    """Everything the artist released only on SoundCloud, newest first, `in_library` marked. Slow the first time
    (each upload is looked up in the store): run in the background, kept for a day."""
    from ..ingest.sources import scsets

    k = name_key(name)
    with app.db.session() as s:
        links, sc_ids = _sc_known(s, app.user_id)
        lib = {_sc_key(t) for t, arts in s.execute(select(Track.title, Track.artists_json).where(
            Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False)))
            if k in {name_key(a) for a in arts or []}}
    api = _api(app)
    # every song of the artist in the store, not only release titles: a single's song is on a later album
    dz_titles: set[str] = set()
    dz_dated: list[tuple[str, str]] = []
    for r in releases_of(app, name, api=api):
        if r.get("source") == "soundcloud" or r.get("hidden"):
            continue
        songs = {_sc_key(r.get("title", ""))}
        full = api.get_json(f"{DZ}/album/{r['deezer_id']}") or {}
        songs |= {_sc_key(t.get("title", "")) for t in dz_album_tracks(api, full)}
        dz_titles |= songs | {album_key(r.get("title", ""))}
        dz_dated += [(r.get("release_date") or "", t) for t in songs]
    sc_path = app.cfg.data_dir / "reports" / "sc_artists.json"
    try:
        cache = read_json(sc_path) or {}
    except (OSError, ValueError):
        cache = {}
    uid, _ = _sc_account(app, name, k, lib, links, cache)
    write_json(sc_path, cache)
    if not uid:
        return []
    ups = scsets.uploads(uid, SC_ALL_UPLOADS)
    out = sc_releases(app, api, name, k, dz_titles, lib, links, sc_ids, cache, days=None, owned_too=True, ups=ups,
                      dz_dated=dz_dated)
    out.sort(key=lambda c: c.get("release_date") or "", reverse=True)
    return out


@router.get("/artists/{name}/soundcloud")
def artist_soundcloud(name: str, app: App = Depends(get_app)):
    """{items, updating}: the cached list at once; made again in the background when older than a day."""
    if not app.cfg.soundcloud_enabled:
        return {"items": [], "updating": False}
    k = name_key(name)
    try:
        d = (read_json(_excl_path(app)) or {}).get(k) or {}
    except (OSError, ValueError):
        d = {}
    stale = d.get("v") != SC_EXCL_V or time.time() - (d.get("at") or 0) > SC_EXCL_TTL_S
    with _excl_lock:
        start = stale and k not in _excl_running
        if start:
            _excl_running.add(k)
    if start:
        def run():
            try:
                items = artist_exclusives(app, name)
                with _excl_lock:
                    try:
                        all_ = read_json(_excl_path(app)) or {}
                    except (OSError, ValueError):
                        all_ = {}
                    all_[k] = {"at": time.time(), "v": SC_EXCL_V, "items": items}
                    _excl_path(app).parent.mkdir(parents=True, exist_ok=True)
                    write_json(_excl_path(app), all_)
            except Exception as e:  # SoundCloud / Deezer did not answer: what was known stays, asked again next time
                log.info("soundcloud exclusives %s: %r", name, e)
            finally:
                with _excl_lock:
                    _excl_running.discard(k)

        threading.Thread(target=run, name="sc-exclusives", daemon=True).start()
    with _excl_lock:
        running = k in _excl_running
    with app.db.session() as s:
        _, sc_ids = _sc_known(s, app.user_id)  # added since the list was made
    items = [{**c, "in_library": c.get("in_library") or (c["deezer_id"] < 0 and -c["deezer_id"] in sc_ids),
              "new": _is_new(c.get("release_date"))} for c in d.get("items") or []]
    return {"items": items, "updating": running}


def refresh_new(app: App) -> list[dict]:
    """New releases (≤ NEW_DAYS) of the most-heard artists that are not in the library. ~1 request per artist."""
    from ..recs.engine import load_taste

    with app.db.session() as s:
        taste = load_taste(s, app.user_id)
        owned = _owned_albums(s, app.user_id)
        links, sc_ids = _sc_known(s, app.user_id)
        lib_titles: dict[str, set[str]] = defaultdict(set)
        for title, arts in s.execute(select(Track.title, Track.artists_json).where(
                Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False))):
            for a in arts or []:
                lib_titles[name_key(a)].add(_sc_key(title))
    api = _api(app)
    sc_path = app.cfg.data_dir / "reports" / "sc_artists.json"
    try:
        sc_cache = read_json(sc_path) or {}
    except (OSError, ValueError):
        sc_cache = {}
    own = Counter(t.artists[0] for t in taste.tracks.values() if t.artists and not t.preview)
    # ≥ 2 own tracks in the library: a guest on one song is not «your artist», and Deezer glues namesakes together
    top = sorted((k for k, v in taste.artist_aff.items() if v > 0 and own[k] >= 2),
                 key=lambda k: -taste.artist_aff[k])[:NEW_ARTISTS]
    try:
        before = read_json(_new_path(app)).get("items") or []
    except (OSError, ValueError, AttributeError):
        before = []
    oldest = time.strftime("%Y-%m-%d", time.localtime(time.time() - NEW_DAYS * 86_400))
    items = []
    failed = in_row = 0
    for k in top:
        name = taste.display.get(k) or k
        rel, missed = [], api.missed
        if in_row < 3:  # no network: the rest would only wait for nothing
            try:
                rel = releases_of(app, name, owned, api, namesakes="new")
            except Exception as e:
                log.warning("releases %s: %s", name, e)
                missed = -1
        dz_ok = not (in_row >= 3 or api.missed != missed)
        if not dz_ok:  # no answer: what was known stays, and the list is made again soon
            failed += 1
            in_row += 1
            items += [r for r in before if r.get("for", name_key(r.get("artist", ""))) == k and (r.get("release_date") or "") >= oldest
                      and not owned.get((album_key(r.get("title", "")), k))]
        else:
            in_row = 0
        for r in rel:
            if r["new"] and not r["in_library"] and not r.get("hidden") and not r.get("suspect"):
                items.append({**r, "artist": r["artist"] or name, "for": k, "score": round(taste.artist_aff.get(k, 0), 2)})
        if app.cfg.soundcloud_enabled and dz_ok:  # without the store's list every upload would look SoundCloud-only
            dz_titles = {album_key(r.get("title", "")) for r in rel} | {_sc_key(r.get("title", "")) for r in rel}
            dz_dated = [(r.get("release_date") or "", _sc_key(r.get("title", ""))) for r in rel]
            try:
                for r in sc_releases(app, api, name, k, dz_titles, lib_titles[k], links, sc_ids, sc_cache, dz_dated=dz_dated):
                    items.append({**r, "in_library": False, "new": True, "artist": r["artist"] or name, "for": k,
                                  "score": round(taste.artist_aff.get(k, 0), 2)})
            except Exception as e:  # SoundCloud did not answer: what was known of it stays
                log.info("soundcloud releases %s: %r", name, e)
                items += [r for r in before if r.get("source") == "soundcloud" and r.get("for") == k
                          and (r.get("release_date") or "") >= oldest]
    write_json(sc_path, sc_cache)
    seen, uniq = set(), []
    for r in sorted(items, key=lambda r: r.get("release_date") or "", reverse=True):
        if (r.get("source"), r["deezer_id"]) not in seen:
            seen.add((r.get("source"), r["deezer_id"]))
            uniq.append(r)
    p = _new_path(app)
    p.parent.mkdir(parents=True, exist_ok=True)
    write_json(p, {"at": time.time(), "items": uniq, "lib": _lib_count(app), "v": NEW_V, "failed": failed})
    try:  # tracklists for «Волна по новинкам» now, in this background thread, not when the wave is asked for
        from ..recs.newwave import release_tracks

        release_tracks(app)
    except Exception as e:
        log.warning("new releases tracklists: %s", e)
    return uniq


def _lib_count(app: App) -> int:
    with app.db.session() as s:
        return s.scalar(select(func.count()).select_from(Track).where(
            Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False))) or 0


def _new_stale(d: dict, lib: int) -> bool:
    """Older than NEW_TTL_S, or the library has grown since (owner 2026-12-05: a friend's first list was made on an
    empty library and stayed empty for a day): +5 tracks, checked at most every 10 min. Not +10 % too (owner
    2026-12-13: the laptop made its list at start, the other device's dmtboy/dekma tracks came by sync after it,
    +13 of 952 waited for the 6 h)."""
    age = time.time() - (d.get("at") or 0)
    if age > NEW_TTL_S or d.get("v") != NEW_V:
        return True
    if d.get("failed") and age > NEW_RETRY_S:
        return True
    was = d.get("lib")
    grew = was is None or lib - was >= 5
    return grew and age > 600


@router.get("/releases/new")
def new_releases(app: App = Depends(get_app)):
    """Cached list at once; refreshed in the background when older than NEW_TTL_S or the library grew."""
    try:
        d = read_json(_new_path(app))
    except (OSError, ValueError):
        d = {}
    stale = _new_stale(d, _lib_count(app))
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
    from ..library.hidden import hidden_dz

    hidden = hidden_dz(app)  # hidden after the daily list was made
    items = [r for r in d.get("items") or [] if r.get("source") == "soundcloud" or r.get("deezer_id") not in hidden]
    return {"items": items, "updating": _new_running.is_set(), "at": d.get("at"), "failed": d.get("failed") or 0}


@router.get("/library/albums/{album_id}/deezer")
def library_album_remote(album_id: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """The Deezer album a library album is, to show «в библиотеке 3 из 12 · весь альбом». Through a track's Deezer
    id (the album that track is on must have the same title), else an album search. null when unknown."""
    alb = s.get(Album, album_id)
    if alb is None or alb.user_id != app.user_id:
        raise HTTPException(404, "album not found")
    have = s.scalar(select(func.count()).select_from(Track).where(
        Track.album_id == album_id, Track.deleted.is_(False), Track.preview.is_(False))) or 0
    api = _api(app)
    want = album_key(alb.title)
    found = None
    dz_ids = s.scalars(select(Track.deezer_id).where(Track.album_id == album_id, Track.deleted.is_(False),
                                                     Track.deezer_id.is_not(None)).limit(3)).all()
    for did in dz_ids:
        a = ((api.get_json(f"{DZ}/track/{did}") or {}).get("album")) or {}
        if a.get("id") and album_key(a.get("title", "")) == want:
            found = a["id"]
            break
    if found is None and alb.artists_json:
        artist = name_key(alb.artists_json[0])
        # without « - EP»: Deezer has no such suffix and finds nothing with it («00 Pools - EP», owner 2026-12-20)
        q = f"{alb.artists_json[0]} {bare_title(alb.title)}"
        for d in (api.get_json(f"{DZ}/search/album", {"q": q, "limit": 10}) or {}).get("data") or []:
            if album_key(d.get("title", "")) == want and name_key((d.get("artist") or {}).get("name", "")) == artist:
                found = d["id"]
                break
    if found is None:  # a SoundCloud set heard or added: its tracks' ingest items know the set
        tids = s.scalars(select(Track.id).where(Track.album_id == album_id)).all()
        for it in s.scalars(select(IngestItem).where(IngestItem.track_id.in_(tids),
                                                    cast(IngestItem.canon_json, String).contains('"sc_set"'))):
            set_id = ((it.canon_json or {}).get("extra") or {}).get("sc_set")
            if set_id:
                return {"deezer_id": int(set_id), "nb_tracks": None, "have": have, "title": alb.title, "sc": True}
        return None
    d = api.get_json(f"{DZ}/album/{found}") or {}
    nb = d.get("nb_tracks") or len(dz_album_tracks(api, d))
    return {"deezer_id": found, "nb_tracks": nb, "have": have, "title": d.get("title"), "record_type": d.get("record_type")}
