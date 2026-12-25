from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import String, cast, select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import IngestItem, Lyrics, Track
from ..db.ops import now_ms
from ..ingest import offers
from ..ingest.canon import read_exportify
from ..ingest.pipeline import (
    STAGE,
    canon_from_track,
    check_result,
    needs_censor_check,
    new_item,
    queue_censor_check,
    sensitive_windows,
)
from ..ingest.worker import UNFINISHED, item_dict
from .deps import get_app, get_session

router = APIRouter()


def _worker(request: Request):
    return request.app.state.ingest


class IngestBody(BaseModel):
    query: str
    deezer_id: str | None = None  # the option the user picked in «Какой это трек?»
    genius_id: int | None = None  # …or a song no store has, as Genius knows it (/ingest/genius)
    place: Literal["album"] | None = None  # where it was asked for (the tester's report)
    asked_at: int | None = None  # ms; the same for every track of «Добавить альбом»: one request, in album order


@router.get("/ingest/options")
def options(q: str, app: App = Depends(get_app)):
    """«Поиск» → «В интернете»: the songs a text query may mean. (Spotify links and ISRCs are unambiguous: none.)
    `track_id`: the same song in the library."""
    from ..ingest.canon import CanonResolver
    from ..metadata.http import ApiClient

    q = q.strip()
    if not q or "open.spotify.com" in q or re.fullmatch(r"[A-Z]{2}[A-Z0-9]{3}\d{7}", q.replace("-", "").upper()):
        return []
    return _marked(app, CanonResolver(ApiClient(app.db, app.cfg.user_agent)).options(q))


@router.get("/ingest/guess")
def guess(q: str, app: App = Depends(get_app)):
    """«Возможно, ты искал»: the same rows for a text the catalog has nothing for."""
    from ..ingest.canon import CanonResolver
    from ..metadata.http import ApiClient

    return _marked(app, CanonResolver(ApiClient(app.db, app.cfg.user_agent)).guess(q.strip())) if q.strip() else []


@router.get("/ingest/genius")
def from_genius(q: str, app: App = Depends(get_app)):
    """«Поиск» → «Нет в магазинах, есть на Genius» (owner 2026-12-22: Пошлая Молли «Спать с тобой» left Deezer — the
    search found nothing, though Genius knows the song, its year and cover). Only when no store has the asked song;
    a row is added by the text with Genius's names, year and cover (see /ingest genius_id)."""
    from ..ingest.canon import CanonResolver, parse_query, text_score
    from ..library.credits import everybody
    from ..metadata.genius import clean_name, for_app, real_pic
    from ..metadata.http import ApiClient
    from ..metadata.sources import Candidate

    q = q.strip()
    if len(q) < 3 or "://" in q:
        return []
    api = ApiClient(app.db, app.cfg.user_agent)
    artists, title = parse_query(q)

    def fits(t: str, arts: list[str]) -> float:
        return text_score(q, artists, title or q, Candidate(source="x", source_id="", title=t, artists=arts, duration_ms=0))

    try:
        if any(fits(c.title, c.artists) >= 0.6 for c in CanonResolver(api).options(q)):
            return []
        hits = for_app(app, api).search_songs(q)
    except Exception:  # Genius cut off / the store not answering: just no such rows
        return []
    out = []
    for h in hits:
        t = clean_name(h.get("title") or "")
        pa = clean_name((h.get("primary_artist") or {}).get("name") or "")
        # «Genius English Translations», «Genius Romanizations»: Genius's own pages, not songs
        if not t or not pa or pa.startswith("Genius ") or h.get("instrumental") or fits(t, [pa]) < 0.6:
            continue
        rd = h.get("release_date_components") or {}
        out.append({"genius_id": h.get("id"), "title": t, "artists": everybody(h) or [pa], "year": rd.get("year"),
                    "cover_url": real_pic(h.get("song_art_image_thumbnail_url")) or real_pic(h.get("song_art_image_url"))})
        if len(out) >= 3:
            break
    marked = _marked(app, [_Named(o["title"], o["artists"]) for o in out])
    return [{**o, "track_id": m["track_id"], "in_library": m["in_library"]} for o, m in zip(out, marked, strict=True)]


class _Named:
    """Enough of a canon for _marked (title + artists, no ids)."""

    def __init__(self, title: str, artists: list[str]):
        self.title, self.artists, self.isrc, self.deezer_id, self.extra = title, artists, None, None, {}

    def to_json(self) -> dict:
        return {"title": self.title, "artists": self.artists}


def genius_canon(app: App, song_id: int):
    """A song no store has, as Genius knows it: names without the Latin brackets, its release, year, cover. Searched
    by the text (source «text»: no preview to check the sound against — the user confirms what is found)."""
    from ..ingest.canon import Canon
    from ..library.credits import everybody
    from ..metadata.genius import clean_name, for_app, real_pic
    from ..metadata.http import ApiClient

    song = for_app(app, ApiClient(app.db, app.cfg.user_agent)).song_full(song_id)
    if not song:
        return None
    title = clean_name(song.get("title") or "")
    arts = everybody(song)
    if not title or not arts:
        return None
    date = song.get("release_date") or ""
    album = (song.get("album") or {})
    return Canon(title=title, artists=arts, album=clean_name(album.get("name") or "") or None,
                 year=int(date[:4]) if date[:4].isdigit() else None,
                 cover_url=real_pic(album.get("cover_art_url")) or real_pic(song.get("song_art_image_url")),
                 source="text", extra={"genius_id": song_id})


class GeniusListen(BaseModel):
    genius_id: int
    again: bool = False


@router.post("/ingest/genius/listen")
def genius_listen(body: GeniusListen, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """▶ on a song only Genius knows (owner 2026-12-25: a new song, no store had it yet, and there was only «Добавить»): the sound
    is looked for and goes to the «Поток» cache, as in /sc/track/listen. {status: loading|ready|failed, track, reason}"""
    from .library import query_tracks

    it = next((x for x in s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, cast(IngestItem.canon_json, String).contains('"genius_id"'))
                                    .order_by(IngestItem.created_at.desc()).limit(300))
               if ((x.canon_json or {}).get("extra") or {}).get("genius_id") == body.genius_id), None)
    if it is not None and it.status == "done" and it.track_id and (t := s.get(Track, it.track_id)) is not None and not t.deleted:
        request.app.state.flow.listen.add(t.id)  # not evicted while it plays
        rows = query_tracks(s, app.user_id, (Track.id == t.id,), include_preview=True)
        return {"status": "ready", "track": rows[0] if rows else None, "reason": None}
    if it is not None and it.status in ("queued", "resolving", "searching", "downloading"):
        return {"status": "loading", "track": None, "reason": None}
    if it is not None and not body.again and it.origin == "listen":
        if it.status == "review":
            return {"status": "failed", "track": None, "reason": "точно такой записи нет, есть похожая. «Добавить» покажет её в «Проверить»"}
        why = [r for r in it.reasons_json or [] if not r.startswith("поток:")]
        return {"status": "failed", "track": None, "reason": (why or [it.error or "звука нигде не нашлось"])[0]}
    try:
        canon = genius_canon(app, body.genius_id)
    except Exception as e:
        return {"status": "failed", "track": None, "reason": f"Genius не ответил: {e}"[:200]}
    if canon is None:
        return {"status": "failed", "track": None, "reason": "Genius больше не знает эту песню"}
    new_item(app, canon.query_text, origin="listen", canon=canon)
    _worker(request).kick()
    return {"status": "loading", "track": None, "reason": None}


def _marked(app: App, found: list) -> list[dict]:
    from .listen import _library_index, _title_match

    with app.db.session() as s:
        own = {tid: (isrc or "").upper() for tid, isrc in s.execute(select(Track.id, Track.isrc).where(
            Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False)))}
        by_dz, by_title = _library_index(s, app.user_id)
        by_isrc = {i: tid for tid, i in own.items() if i}
        out = []
        for c in found:
            tids = (by_isrc.get((c.isrc or "").upper()), by_dz.get(int(c.deezer_id or 0)),
                    _title_match(s, by_title, c.title, c.artists[0] if c.artists else "", c.deezer_id, c.isrc))
            tid = next((t for t in tids if t in own), None)
            out.append({**c.to_json(), "album_id": c.extra.get("album_id"), "track_id": tid, "in_library": tid is not None})
    return out


@router.post("/ingest")
def ingest(body: IngestBody, request: Request, app: App = Depends(get_app)):
    if not body.query.strip():
        raise HTTPException(400, "empty query")
    canon = None
    if body.genius_id and not body.deezer_id:
        try:
            canon = genius_canon(app, body.genius_id)
        except Exception:
            canon = None  # Genius not answering: the typed text still works
    if body.deezer_id:
        from ..ingest.canon import CanonResolver
        from ..metadata.http import ApiClient

        canon = CanonResolver(ApiClient(app.db, app.cfg.user_agent)).from_deezer_id(body.deezer_id)
        if canon is None:
            raise HTTPException(404, "трек не найден на Deezer")
        if body.place:
            canon.extra["place"] = body.place
    iid = new_item(app, canon.query_text if canon else body.query,
                   origin="spotify" if "open.spotify.com" in body.query else "search", canon=canon,
                   asked_at=body.asked_at)
    _worker(request).kick()
    return {"id": iid}


@router.post("/ingest/{iid}/next")
def search_further(iid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Не тот — искать дальше»: drop what this search added / staged and look for the next candidate."""
    from ..ingest.canon import Canon
    from ..ingest.pipeline import cand_key
    from ..sync import store

    it = _own(s, app, iid)
    if it.status in ("queued", "resolving", "searching", "downloading"):
        raise HTTPException(409, "поиск ещё идёт")
    offers.refuse(s, it)  # also when the song is asked for anew, by another request
    if not it.canon_json:
        raise HTTPException(409, "нечего продолжать")
    import copy

    canon = Canon.from_json(copy.deepcopy(it.canon_json))  # a copy: in-place edits would not be saved
    if (it.candidate_json or {}).get("already"):  # «Всё равно скачать»: a second copy, the first one stays
        canon.extra["again"] = True
        it.replace_track_id = None
    excl = set(canon.extra.get("exclude") or [])
    if it.candidate_json and it.candidate_json.get("source"):
        excl.add(cand_key(it.candidate_json))
    canon.extra["exclude"] = sorted(excl)
    if it.status == "done" and it.track_id and not it.replace_track_id:
        t = s.get(Track, it.track_id)
        if t is not None and not t.deleted:
            app.writer(s).delete(t)
            s.flush()
            from ..db.models import File

            f = s.get(File, t.file_hash)
            if f is not None and f in store.orphan_files(s):
                store.remove_file(app.cfg.lib_root, f, trash=False)  # the wrong version: not worth keeping
    if it.staged_path:
        import shutil

        shutil.rmtree(app.cfg.staging_dir / iid, ignore_errors=True)
    it.canon_json = canon.to_json()
    it.status, it.error, it.track_id, it.staged_path, it.score, it.candidate_json = "queued", None, None, None, None, None
    it.asked_at = now_ms()
    s.commit()
    _worker(request).kick()
    return item_dict(it)


@router.delete("/ingest/history")
def clear_history(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Forget finished searches (what was added stays in the library). Running ones and «Поток» stay."""
    import shutil

    from sqlalchemy import delete

    these = (IngestItem.user_id == app.user_id, IngestItem.origin.not_in(("flow", "listen", "verify", "complaint")),
             IngestItem.status.in_(("done", "not_found", "failed", "rejected")))
    for iid in s.scalars(select(IngestItem.id).where(*these, IngestItem.staged_path.is_not(None))):
        shutil.rmtree(app.cfg.staging_dir / iid, ignore_errors=True)
    return {"deleted": s.execute(delete(IngestItem).where(*these)).rowcount}


@router.post("/ingest/csv")
def ingest_csv(request: Request, text: str = Body(..., media_type="text/plain"), app: App = Depends(get_app)):
    """Exportify CSV: one queued item per row, with Spotify's own canon (ISRC, explicit, credits)."""
    canons = read_exportify(text)
    asked = now_ms()
    for c in canons:
        new_item(app, c.query_text, origin="csv", canon=c, asked_at=asked)
    _worker(request).kick()
    return {"queued": len(canons)}


@router.get("/ingest")
def list_ingest(limit: int = 200, flow: bool = False, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    q = select(IngestItem).where(IngestItem.user_id == app.user_id)
    if not flow:  # «Поток» buffer downloads are background noise in the search history
        q = q.where(IngestItem.origin.not_in(("flow", "listen", "verify", "complaint")))
    q = q.order_by(IngestItem.created_at.desc()).limit(limit)
    return [item_dict(it) for it in s.scalars(q)]


def _own(s: Session, app: App, iid: str) -> IngestItem:
    it = s.get(IngestItem, iid)
    if it is None or it.user_id != app.user_id:
        raise HTTPException(404)
    return it


@router.post("/ingest/{iid}/accept")
def accept(iid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    it = _own(s, app, iid)
    if it.status == "proposed":  # audit suggestion: now go and search
        it.status, it.asked_at = "queued", now_ms()
        s.commit()
        _worker(request).kick()
        return item_dict(it)
    if it.status != "review":
        raise HTTPException(409, f"item is {it.status}")
    s.commit()
    return item_dict(_worker(request).ingest.accept(iid))


@router.post("/ingest/{iid}/reject")
def reject(iid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    it = _own(s, app, iid)
    if it.status not in ("review", "proposed"):
        raise HTTPException(409, f"item is {it.status}")
    s.commit()
    return item_dict(_worker(request).ingest.reject(iid))


@router.post("/ingest/{iid}/restore")
def restore(iid: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Вернуть» right after «Отклонить»: the offer waits again (its file is kept until the next start)."""
    it = _own(s, app, iid)
    found = (it.candidate_json or {}).get("source")
    if it.status != "rejected" or found and not (it.staged_path and Path(it.staged_path).exists()):
        raise HTTPException(409, "предложения больше нет")
    offers.unrefuse(s, it)
    it.status, it.updated_at = "review" if found else "proposed", now_ms()
    return item_dict(it)


@router.post("/ingest/{iid}/again")
def look_again(iid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Искать ещё» on an offer: it stays where it is, a new search runs; offers.settle leaves one of the two."""
    import copy

    from ..ingest.canon import Canon

    it = _own(s, app, iid)
    if it.status != "review" or not it.canon_json:
        raise HTTPException(409, f"item is {it.status}")
    running = s.scalar(select(IngestItem.id).where(
        IngestItem.canon_json["extra"]["again_of"].as_string() == iid,
        IngestItem.status.in_(("queued", "resolving", "searching", "downloading"))))
    if running:
        return {"id": running}
    canon = Canon.from_json(copy.deepcopy(it.canon_json))
    canon.extra["again_of"] = iid
    query, origin, track = it.query, it.origin, it.replace_track_id
    s.commit()
    new = new_item(app, query, origin=origin, canon=canon, replace_track_id=track, asked_at=now_ms())
    _worker(request).kick()
    return {"id": new}


@router.post("/ingest/{iid}/retry")
def retry(iid: str, request: Request, refused: bool = False, app: App = Depends(get_app),
          s: Session = Depends(get_session, scope="function")):
    """`refused`: the versions the user refused may be offered again."""
    it = _own(s, app, iid)
    if refused:
        offers.unrefuse(s, it, every=True)
    if it.staged_path:  # of an offer that was refused
        import shutil

        shutil.rmtree(app.cfg.staging_dir / iid, ignore_errors=True)
        it.staged_path = None
    it.status, it.error, it.asked_at = "queued", None, now_ms()
    s.commit()
    _worker(request).kick()
    return item_dict(it)


@router.get("/ingest/{iid}/audio")
def staged_audio(iid: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Listen to a staged candidate before accepting it."""
    it = _own(s, app, iid)
    if not it.staged_path or not Path(it.staged_path).exists():
        raise HTTPException(404)
    return FileResponse(it.staged_path)


@router.post("/tracks/{track_id}/replace")
def replace_version(track_id: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Заменить версию»: search the original (explicit) again; on success only the file changes."""
    t = s.get(Track, track_id)
    if t is None or t.user_id != app.user_id:
        raise HTTPException(404)
    canon = canon_from_track(app, track_id)
    iid = new_item(app, canon.query_text, origin="replace", canon=None, replace_track_id=track_id)
    _worker(request).kick()
    return {"id": iid}


@router.post("/tracks/{track_id}/censor-check")
def censor_check(track_id: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Проверить на цензуру»: the track's file against versions from the sources; a file that lost words is
    replaced (likes, plays, playlists stay). The app shows how it goes and what came out (GET /censor-checks/{id})."""
    t = s.get(Track, track_id)
    if t is None or t.user_id != app.user_id:
        raise HTTPException(404)
    for it in s.scalars(select(IngestItem).where(IngestItem.replace_track_id == track_id, IngestItem.origin == "verify",
                                                 IngestItem.asked_at > 0, IngestItem.status.in_(UNFINISHED))):
        return {"id": it.id}  # pressed twice
    s.rollback()
    iid = queue_censor_check(app, track_id, asked=True)
    if iid is None:
        raise HTTPException(409, "файла трека нет на этом устройстве")
    _worker(request).kick()
    return {"id": iid}


@router.get("/censor-checks/{iid}")
def censor_check_result(iid: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from .library import query_tracks

    it = _own(s, app, iid)
    st = STAGE.get(iid)
    track = query_tracks(s, app.user_id, (Track.id == it.replace_track_id,), include_preview=True)
    return {**check_result(it), "id": iid, "stage": st[1] if st else None, "track": track[0] if track else None}


@router.post("/library/censor-check")
def censor_check_library(request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Every library track whose lyrics swear / name drugs and that was not re-checked yet (2026-12-05: the owner
    found store edits among tracks imported before the spectral comparison)."""
    rows = s.execute(select(Track.id, Lyrics.lrc_text).join(Lyrics, Lyrics.track_id == Track.id).where(
        Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False))).all()
    queued = 0
    for tid, lrc in rows:
        # checked before — under older rules (CHECK_V) it is checked again
        if not sensitive_windows(lrc or "", lrc or "")[0] or not needs_censor_check(s, tid):
            continue
        if queue_censor_check(app, tid):
            queued += 1
    _worker(request).kick()
    return {"queued": queued}


@router.get("/library/censor-check")
def censor_check_status(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Progress of the re-check: items left, checked, files replaced."""
    items = s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "verify")).all()
    mine = [i for i in items if (i.canon_json or {}).get("extra", {}).get("verify_file")]
    left = sum(1 for i in mine if i.status in ("queued", "resolving", "searching"))
    replaced = sum(1 for i in mine if i.status == "done" and i.track_id)
    return {"total": len(mine), "left": left, "replaced": replaced}
