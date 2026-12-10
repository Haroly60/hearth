"""«Отправить другу» (owner 2026-12-06): the sender offers tracks from the menu, the friend sees «Тебе прислали…» and
only after «Добавить» their Hearth takes the files — through the same door as the exchange (friends.py), so an offer
opens nothing new. The sender's titles, album and cover come along: a track that no store has arrives whole."""

from __future__ import annotations

import logging
import shutil
import threading
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING

import httpx
from fastapi import Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from .api.deps import get_app, get_session
from .context import App
from .db.ids import uuid7
from .db.models import Album, Cover, File, Friend, FriendOffer, Track
from .db.ops import now_ms

if TYPE_CHECKING:
    from .friends import FriendService

log = logging.getLogger("hearth.gifts")
MAX_TRACKS, MAX_WAITING = 200, 20
MAX_COVER = 20 << 20
FILE_S = 1800.0  # a slow friend is waited for: nobody stands at the player


class GiftTrack(BaseModel):
    sha: str = Field(pattern=r"^[0-9a-f]{64}$")
    ext: str = Field(pattern=r"^[a-z0-9]{2,5}$")
    size: int = Field(gt=0)
    title: str = Field(min_length=1, max_length=300)
    artists: list[str] = Field(min_length=1, max_length=30)
    album: str | None = Field(None, max_length=300)
    album_artists: list[str] = Field(default_factory=list, max_length=30)
    year: int | None = None
    track_no: int | None = Field(None, ge=0, le=9999)
    disc_no: int | None = Field(None, ge=0, le=999)
    genre: str | None = Field(None, max_length=100)
    duration_ms: int = Field(gt=0)
    isrc: str | None = Field(None, max_length=20)
    explicit: bool | None = None
    deezer_id: int | None = None
    cover: bool = False


class Offer(BaseModel):
    tracks: list[GiftTrack] = Field(min_length=1, max_length=MAX_TRACKS)


# ---------------------------------------------------------------- network side (routes are added in friends.py)

def routes(router, get_friend) -> None:
    @router.post("/offer")
    def offer(body: Offer, friend: str = Depends(get_friend), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
        tracks = [t.model_dump() for t in body.tracks]
        waiting = list(s.scalars(select(FriendOffer).where(FriendOffer.device_id == friend, FriendOffer.status != "done")))
        if any([t["sha"] for t in o.tracks_json] == [t["sha"] for t in tracks] for o in waiting):
            return {"ok": True}  # pressed twice
        if len(waiting) >= MAX_WAITING:
            raise HTTPException(429, "too many offers")
        s.add(FriendOffer(id=uuid7(), device_id=friend, tracks_json=tracks, status="waiting", done=0, created_at=now_ms()))
        s.commit()
        if app.friends is not None:
            app.friends.publish({"type": "offers"})
        return {"ok": True}

    @router.get("/cover/{sha}")
    def cover(sha: str, friend: str = Depends(get_friend), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
        """The cover of the album this file's track is on."""
        rel = s.scalar(select(Cover.path_rel).join(Album, Album.cover_file_hash == Cover.hash)
                       .join(Track, Track.album_id == Album.id)
                       .where(Track.file_hash == sha, Track.user_id == app.user_id, Track.deleted.is_(False),
                              Track.preview.is_(False)).limit(1))
        p = app.cfg.covers_dir / rel if rel else None
        if p is None or not p.exists():
            raise HTTPException(404)
        return FileResponse(p)


# ---------------------------------------------------------------- giving

def describe(s: Session, app: App, track_ids: list[str]) -> list[GiftTrack]:
    """These library tracks as they travel, without those that have no file here."""
    rows = {t.id: (t, f, a) for t, f, a in s.execute(
        select(Track, File, Album).join(File, File.sha256_audio == Track.file_hash).outerjoin(Album, Album.id == Track.album_id)
        .where(Track.id.in_(track_ids), Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False)))}
    out = []
    for t, f, a in (rows[i] for i in dict.fromkeys(track_ids) if i in rows):
        if not (app.cfg.lib_root / f.path_rel).exists():
            continue
        out.append(GiftTrack.model_construct(
            sha=f.sha256_audio, ext=f.format, size=f.size, title=t.title[:300],
            artists=[x[:300] for x in (t.artists_json or ["?"])[:30]], album=a.title[:300] if a else None,
            album_artists=list(a.artists_json or [])[:30] if a else [], year=a.year if a else None, track_no=t.track_no,
            disc_no=t.disc_no, genre=(t.genre or "")[:100] or None, duration_ms=f.duration_ms, isrc=(t.isrc or "")[:20] or None,
            explicit=t.explicit, deezer_id=t.deezer_id, cover=bool(a and a.cover_file_hash)))
    return out


class SendError(RuntimeError):
    pass


def send(svc: FriendService, did: str, track_ids: list[str]) -> int:
    """Offer these library tracks to a friend; how many went."""
    app = svc.app
    if not svc.active:
        raise SendError("обмен с друзьями выключен или на паузе")
    ln = svc.links().get(did)
    if ln is None:
        raise SendError("друг удалён")
    with app.db.session() as s:
        out = [t.model_dump() for t in describe(s, app, track_ids)]
    if not out:
        raise SendError("файлов этих треков нет на этом компьютере")
    try:
        for i in range(0, len(out), MAX_TRACKS):
            r = ln.http.post("/friends/offer", json={"tracks": out[i:i + MAX_TRACKS]})
            if r.status_code != 200:
                raise SendError({401: "друг удалил тебя из друзей", 404: "у друга старая версия Hearth: пусть обновит",
                                 429: "у друга уже много неразобранных посылок", 503: "у друга обмен выключен или на паузе"}
                                .get(r.status_code, f"Hearth друга ответил ошибкой {r.status_code}"))
    except httpx.HTTPError as e:
        svc.kick()
        raise SendError("друг не в сети") from e
    return len(out)


# ---------------------------------------------------------------- taking

_LOCK = threading.Lock()  # one parcel at a time


def offers(app: App) -> list[dict]:
    with app.db.session() as s:
        return [{"id": o.id, "from": name or "друг", "status": o.status, "done": o.done, "error": o.error, "total": len(o.tracks_json),
                 "size": sum(t["size"] for t in o.tracks_json),
                 "tracks": [{k: t[k] for k in ("title", "artists", "album", "duration_ms")} for t in o.tracks_json]}
                for o, name in s.execute(select(FriendOffer, Friend.name).join(Friend, Friend.device_id == FriendOffer.device_id)
                                         .order_by(FriendOffer.created_at))]


def answer(svc: FriendService, oid: str, ok: bool) -> bool:
    """Take it (again) / throw it away."""
    with svc.app.db.session() as s:
        o = s.get(FriendOffer, oid)
        if o is None or o.status == "loading":
            return False
        if not ok or o.status == "done":
            s.delete(o)
        else:
            o.status, o.done, o.error = "loading", 0, None
    svc.publish({"type": "offers"})
    if ok:
        threading.Thread(target=take, args=(svc, oid), name="gift", daemon=True).start()
    return True


def recover(app: App) -> None:
    """Hearth was closed while a parcel was coming: ask again."""
    with app.db.session() as s:
        s.execute(update(FriendOffer).where(FriendOffer.status == "loading").values(status="waiting", done=0))


def take(svc: FriendService, oid: str) -> None:
    app = svc.app
    with app.db.session() as s:
        o = s.get(FriendOffer, oid)
        if o is None or o.status != "loading":
            return
        did, tracks = o.device_id, [GiftTrack(**t) for t in o.tracks_json]
    work, failed, why, new = app.cfg.staging_dir / f"gift-{oid}", 0, "", []
    with _LOCK:
        for n, t in enumerate(tracks, 1):
            try:
                if (tid := _take_one(svc, did, t, work)) is not None:
                    new.append(tid)
            except Exception as e:
                log.warning("gift %s: %r", t.title, e)
                failed += 1
                why = str(e) if isinstance(e, RuntimeError) else "друг не в сети" if isinstance(e, httpx.HTTPError) else "файл не открылся"
            with app.db.session() as s:
                s.execute(update(FriendOffer).where(FriendOffer.id == oid).values(done=n))
            svc.publish({"type": "offers"})
        shutil.rmtree(work, ignore_errors=True)
    with app.db.session() as s:
        s.execute(update(FriendOffer).where(FriendOffer.id == oid).values(
            status="failed" if failed else "done", done=len(tracks) - failed, error=why or None))
    svc.publish({"type": "offers"})
    svc.publish({"type": "library_changed"})
    from .metadata.matcher import Matcher

    for tid in new:  # lyrics, MBID: after the tracks are there
        try:
            Matcher(app).enrich(tid)
        except Exception as e:
            log.info("gift enrich: %r", e)


def _take_one(svc: FriendService, did: str, t: GiftTrack, work) -> str | None:
    """The new track's id; None = it was in the library already."""
    app = svc.app
    with app.db.session() as s:
        if s.scalar(select(func.count()).select_from(Track).where(
                Track.user_id == app.user_id, Track.file_hash == t.sha, Track.deleted.is_(False), Track.preview.is_(False))):
            return None
    path = svc.download(did, t.sha, t.ext, work, FILE_S)
    tid = add_file(app, t, path, lambda: _cover(svc, did, t.sha))
    path.unlink(missing_ok=True)
    svc.count_got(did)
    return tid


def add_file(app: App, t: GiftTrack, path: Path, cover: Callable[[], bytes | None], preview: bool = False) -> str:
    """A file from a friend into the library, with the titles and the cover they have. `cover` is asked only when needed.
    `preview`: only to listen to, into the «Поток» cache."""
    from .ingest.canon import Canon
    from .ingest.pipeline import Ingest
    from .library.covers import store_cover

    canon = Canon(t.title, t.artists, duration_ms=t.duration_ms, isrc=t.isrc, explicit=t.explicit, album=t.album, year=t.year,
                  deezer_id=str(t.deezer_id) if t.deezer_id else None, source="friend", extra={"album_artists": t.album_artists})
    tid = Ingest(app, sources=[]).import_file(path, canon, 1.0, preview=preview)
    with app.db.session() as s:
        tr = s.get(Track, tid)
        album = s.get(Album, tr.album_id) if tr.album_id else None
        need_cover = t.cover and album is not None and not album.cover_file_hash
    data = cover() if need_cover else None
    with app.db.session() as s:
        tr = s.get(Track, tid)
        w = app.writer_for(s, tr)
        w.update(tr, track_no=tr.track_no or t.track_no, disc_no=tr.disc_no or t.disc_no, genre=tr.genre or t.genre)
        album = s.get(Album, tr.album_id) if tr.album_id else None
        if data and album is not None and not album.cover_file_hash and (c := store_cover(s, w, app.cfg.covers_dir, data, "friend")):
            w.update(album, cover_file_hash=c.hash)
            w.update(tr, palette_json=c.palette_json)
    return tid


def _cover(svc: FriendService, did: str, sha: str) -> bytes | None:
    try:
        buf = bytearray()
        with svc.links()[did].http.stream("GET", f"/friends/cover/{sha}") as r:
            if r.status_code != 200:
                return None
            for data in r.iter_bytes():
                buf += data
                if len(buf) > MAX_COVER:
                    return None
        return bytes(buf)
    except (httpx.HTTPError, KeyError):  # the track matters more than its picture
        return None
