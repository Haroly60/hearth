from __future__ import annotations

import io
import json
import logging
import shutil
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import Album, Cover, File, ImportIssue, Like, Lyrics, Track
from ..db.ops import now_ms
from ..library.dedup import canon_artists
from ..library.stars import starred
from .deps import fast_json, get_app, get_session

router = APIRouter()
log = logging.getLogger("hearth.api")


def track_dict(t: Track, album: Album | None, f: File | None, like: int, lyrics_kind: str | None) -> dict:
    return {
        "id": t.id, "title": t.title, "artists": t.artists_json, "album_id": t.album_id,
        "album": album.title if album else None, "album_artists": album.artists_json if album else [],
        "year": album.year if album else None,
        "cover": album.cover_file_hash if album else None, "track_no": t.track_no, "disc_no": t.disc_no,
        "duration_ms": t.duration_ms, "genre": t.genre, "isrc": t.isrc, "explicit": t.explicit,
        "version_type": t.version_type, "palette": t.palette_json, "replaygain": t.replaygain_track,
        "loudness": t.loudness_lufs, "match_status": t.match_status, "match_confidence": t.match_confidence, "added_at": t.added_at,
        "format": f.format if f else None, "bitrate": f.bitrate if f else None,
        "lossless": f.lossless if f else False, "sample_rate": f.sample_rate if f else None, "play_rate": f.play_rate if f else None,
        "play_tempo": f.play_tempo if f else None,
        "liked": like, "lyrics": lyrics_kind, "preview": t.preview,
        # from a YouTube video, still tied to its uploader's channel: the album page offers «Найти оригинал»
        "yt": bool(t.match_note and t.match_note.startswith('{"source": "youtube"') and '"yt_channel": "' in t.match_note),
        # the stream URL carries it: a file swapped under the same track (verify / upgrade) is a new URL, not
        # the old audio from the immutable HTTP cache
        # …and a tempo fix set later is another stream too
        "file": (t.file_hash[:12] + (f"-t{f.play_tempo:.4f}" if f and f.play_tempo else "")) if t.file_hash else None,
    }


def query_tracks(s: Session, user_id: str, where=(), include_preview: bool = False) -> list[dict]:
    q = (select(Track, Album, File, Like.value, Lyrics.kind)
         .outerjoin(Album, Album.id == Track.album_id)
         .outerjoin(File, File.sha256_audio == Track.file_hash)
         .outerjoin(Like, (Like.track_id == Track.id) & (Like.user_id == user_id))
         .outerjoin(Lyrics, Lyrics.track_id == Track.id)
         .where(Track.user_id == user_id, Track.deleted.is_(False), *where))
    if not include_preview:
        q = q.where(Track.preview.is_(False))
    return [track_dict(t, a, f, lv or 0, lk) for t, a, f, lv, lk in s.execute(q)]


@router.get("/library/tracks")
def tracks(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    return fast_json(query_tracks(s, app.user_id))


class Ids(BaseModel):
    ids: list[str]


@router.post("/library/tracks/by-ids")
def tracks_by_ids(body: Ids, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Also the finds of «Поток», which are in no list of the library: for a queue that is remembered by its ids."""
    out = []
    for i in range(0, len(body.ids), 500):
        out += query_tracks(s, app.user_id, (Track.id.in_(body.ids[i:i + 500]),), include_preview=True)
    return fast_json(out)


@router.get("/library/order/{scope}")
def own_order(scope: Literal["library", "liked"], app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Track ids in the user's own order (library/order.py)."""
    from ..library.order import keys

    return fast_json([tid for _, tid in keys(s, app.user_id, scope)])


class OrderMove(BaseModel):
    ids: list[str]
    after: str | None = None  # None = on top


@router.post("/library/order/{scope}")
def move_tracks(scope: Literal["library", "liked"], body: OrderMove, app: App = Depends(get_app),
                s: Session = Depends(get_session, scope="function")):
    from ..library.order import move

    try:
        move(app, s, scope, body.ids, body.after)
    except LookupError:
        raise HTTPException(404, "track not found") from None
    return {"ok": True}


@router.get("/library/albums")
def albums(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    counts = dict(s.execute(select(Track.album_id, func.count()).where(
        Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False)).group_by(Track.album_id)).all())
    from ..library.dedup import release_kind

    last_no = dict(s.execute(select(Track.album_id, func.max(Track.track_no)).where(
        Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False)).group_by(Track.album_id)).all())
    absorbed = _absorbed_singles(s, app.user_id, counts)
    out = []
    for a in s.scalars(select(Album).where(Album.user_id == app.user_id, Album.deleted.is_(False))):
        if counts.get(a.id):
            out.append({"id": a.id, "title": a.title, "artists": a.artists_json, "year": a.year,
                        "cover": a.cover_file_hash, "track_count": counts[a.id],
                        "kind": release_kind(a.title, counts[a.id], last_no.get(a.id)),
                        "absorbed_into": absorbed.get(a.id)})
    return fast_json(out)


def _absorbed_singles(s: Session, user_id: str, counts: dict) -> dict[str, str]:
    """single album id -> the album that also has its song (same title + primary artist, length within 3 s).
    A single that later came out on an album is not shown apart (owner 2026-12-05) — the data stays as is."""
    from ..library.dedup import _title_key, name_key

    rows = s.execute(select(Track.album_id, Track.title, Track.artists_json, Track.duration_ms).where(
        Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False), Track.album_id.is_not(None))).all()
    in_albums: dict[tuple[str, str], list[tuple[str, int]]] = {}
    for aid, title, arts, dur in rows:
        if counts.get(aid, 0) >= 2:
            in_albums.setdefault((_title_key(title), name_key((arts or [""])[0])), []).append((aid, dur or 0))
    out = {}
    for aid, title, arts, dur in rows:
        if counts.get(aid) != 1:
            continue
        for other, odur in in_albums.get((_title_key(title), name_key((arts or [""])[0])), []):
            if abs(odur - (dur or 0)) <= 3000:
                out[aid] = other
                break
    return out


class TrackPatch(BaseModel):
    title: str | None = None
    artists: list[str] | None = None
    genre: str | None = None
    track_no: int | None = None
    disc_no: int | None = None
    explicit: bool | None = None
    version_type: str | None = None


@router.patch("/tracks/{track_id}")
def patch_track(track_id: str, body: TrackPatch, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    t = _own_track(s, app, track_id)
    upd = body.model_dump(exclude_none=True)
    if "artists" in upd:
        upd["artists_json"] = canon_artists(s, app.user_id, upd.pop("artists"))
    app.writer(s).update(t, **upd)
    return {"ok": True}


class ReleasePatch(BaseModel):
    album: str
    album_artists: list[str]
    year: int | None = None


@router.patch("/tracks/{track_id}/release")
def patch_release(track_id: str, body: ReleasePatch, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """The track's release by hand (owner 2026-12-22: a song no catalog knows, set up as it should be). Another title
    or artist: the track goes to that album of the library, or — alone on its own — its album is renamed in place
    (its cover stays); else a new album gets the old one's cover. The year is that album's."""
    from ..library.dedup import name_key
    from ..library.scanner import ALBUM_LOCK

    t = _own_track(s, app, track_id)
    title = body.album.strip()
    arts = canon_artists(s, app.user_id, [a.strip() for a in body.album_artists if a.strip()]) or list(t.artists_json or [])
    if not title:
        raise HTTPException(400, "нужно название альбома")
    if body.year is not None and not 1000 <= body.year <= 2100:
        raise HTTPException(400, "год — четыре цифры")
    w = app.writer(s)
    with ALBUM_LOCK:
        old = s.get(Album, t.album_id) if t.album_id else None
        same = old is not None and old.title == title and [name_key(a) for a in old.artists_json or []] == [name_key(a) for a in arts]
        if same:
            if old.artists_json != arts:
                w.update(old, artists_json=arts)
            if body.year != old.year:
                w.update(old, year=body.year)
            return {"album_id": old.id}
        key = name_key(arts[0]) if arts else ""
        target = next((a for a in s.scalars(select(Album).where(Album.user_id == app.user_id, Album.deleted.is_(False)))
                       if a.id != (old.id if old else None) and a.title.casefold() == title.casefold()
                       and (name_key(a.artists_json[0]) if a.artists_json else "") == key), None)
        alone = old is not None and s.scalar(select(func.count()).select_from(Track).where(
            Track.album_id == old.id, Track.deleted.is_(False), Track.preview.is_(False))) <= 1
        if target is None and alone:
            w.update(old, title=title, artists_json=arts, year=body.year)
            return {"album_id": old.id}
        if target is None:
            from ..db.ids import uuid7

            target = w.create(Album, id=uuid7(), user_id=app.user_id, title=title, artists_json=arts, year=body.year,
                              cover_file_hash=old.cover_file_hash if old else None)
        elif body.year and target.year != body.year:
            w.update(target, year=body.year)
        cover = s.get(Cover, target.cover_file_hash) if target.cover_file_hash else None
        w.update(t, album_id=target.id, **({"palette_json": cover.palette_json} if cover is not None else {}))
        if old is not None and alone:
            s.flush()
            w.delete(old)
    return {"album_id": target.id}


@router.delete("/tracks/{track_id}")
def delete_track(track_id: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Track + its library file (if nothing else uses it) + an album left empty."""
    from ..library.remove import remove_tracks

    _own_track(s, app, track_id)
    remove_tracks(s, app, [track_id])
    return {"ok": True}


class RemoveBody(BaseModel):
    ids: list[str]


@router.post("/library/remove")
def remove_many(body: RemoveBody, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from ..library.remove import remove_tracks

    return {"removed": remove_tracks(s, app, body.ids)}


@router.get("/library/trash")
def trash_list(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Библиотека» → «Удалённые»: what can still come back (30 days)."""
    from ..library.remove import trash

    return trash(s, app)


@router.post("/library/restore")
def restore(body: RemoveBody, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from ..library.remove import restore_tracks

    return {"restored": restore_tracks(s, app, body.ids)}


@router.get("/library/missing")
def missing_files(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from ..library.remove import missing

    return missing(s, app)


def _own_track(s: Session, app: App, track_id: str) -> Track:
    t = s.get(Track, track_id)
    if t is None or t.user_id != app.user_id or t.deleted:
        raise HTTPException(404, "track not found")
    return t


def _playable(app: App, f: File | None) -> Path | None:
    """The file to play; one sped up with the pitch kept: its copy at the original tempo."""
    path = app.cfg.lib_root / f.path_rel if f else None
    if path is None or not path.exists():
        return None
    if f.play_tempo:
        from ..library import tempofix

        try:
            return Path(tempofix.stretched(app.cfg.cache_dir, path, f.sha256_audio, f.play_tempo))
        except Exception as e:  # the file as it is beats silence
            log.warning("tempo fix of %s: %r", f.path_rel, e)
    return path


def sound_file(app: App, s: Session, track_id: str) -> tuple[Path, int]:
    """For the sound program (player/sound.py): the file and how long it sounds, ms."""
    t = s.get(Track, track_id)
    path = _playable(app, s.get(File, t.file_hash)) if t and t.file_hash else None
    if path is None:
        raise FileNotFoundError(track_id)
    return path, t.duration_ms or 0


@router.get("/stream/{track_id}")
def stream(track_id: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    t = _own_track(s, app, track_id)
    f = s.get(File, t.file_hash)
    path = _playable(app, f)
    if path is None:
        raise HTTPException(404, "file missing on this device")
    if path.suffix == ".flac" and f.format != "flac":
        return FileResponse(path, media_type="audio/flac", headers={"Cache-Control": "private, max-age=31536000, immutable"})
    media = {"mp3": "audio/mpeg", "flac": "audio/flac", "m4a": "audio/mp4", "opus": "audio/ogg",
             "ogg": "audio/ogg", "wav": "audio/wav"}.get(f.format, "application/octet-stream")
    return FileResponse(path, media_type=media, headers={"Cache-Control": "private, max-age=31536000, immutable"})


class PlaybackError(BaseModel):
    track_id: str
    error: str
    context: str | None = None


@router.post("/client/playback-error")
def playback_error(body: PlaybackError, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """The player could not play a track: one line in <data>/logs/playback.log with what the file is, so a skip
    («Поток» on Windows, 2026-12-05) can be explained from the log instead of guessed."""
    import time

    t = s.get(Track, body.track_id)
    f = s.get(File, t.file_hash) if t else None
    path = app.cfg.lib_root / f.path_rel if f else None
    size = path.stat().st_size if path and path.exists() else None
    line = (f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{body.context or '-'}\t{body.track_id}\t"
            f"{', '.join(t.artists_json) if t else '?'} - {t.title if t else '?'}\tpreview={t.preview if t else '?'}\t"
            f"{f.format if f else '?'}/{f.codec if f else '?'}\tsize={size}\t{path}\t{body.error[:300]}\n")
    log = app.cfg.data_dir / "logs" / "playback.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    if log.exists() and log.stat().st_size > 1_000_000:
        log.replace(log.with_suffix(".old.log"))
    with log.open("a", encoding="utf-8") as fh:
        fh.write(line)
    return {"ok": True}


@router.get("/covers/{h}")
def cover(h: str, size: int | None = Query(None, ge=32, le=2000), app: App = Depends(get_app),
          s: Session = Depends(get_session, scope="function")):
    c = s.get(Cover, h)
    if c is None:
        raise HTTPException(404)
    src = app.cfg.covers_dir / c.path_rel
    headers = {"Cache-Control": "public, max-age=31536000, immutable"}
    if not size or size >= max(c.width, c.height):
        return FileResponse(src, headers=headers)
    thumb = app.cfg.cache_dir / "thumbs" / f"{h}_{size}.webp"
    if not thumb.exists():
        thumb.parent.mkdir(parents=True, exist_ok=True)
        from PIL import Image  # lazy: only when a thumbnail is missing from the disk cache

        with Image.open(src) as im:
            im.draft("RGB", (size, size))  # JPEG: decode a 3000px cover at reduced scale, not ~27 MB of RGB
            img = im.convert("RGB")
        img.thumbnail((size, size), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, "WEBP", quality=88)
        thumb.write_bytes(buf.getvalue())
    return Response(thumb.read_bytes(), media_type="image/webp", headers=headers)


LYRICS_RECHECK_MS = 30 * 86_400_000  # «не найдено» / text without timings is asked again after 30 days
# the lookup got better (2026-12-06: SoundCloud names — «+feat», «Artist & Artist» accounts, the store's shorter
# title): anything checked before is asked again once
LYRICS_RULES_AT = 1_797_811_200_000  # 2026-12-21 00:00 UTC: Genius as the last source (before: 2026-12-05, SoundCloud names)
# LRCLIB's search took a text by length alone (Funeral «last time» got «last night»): a synced LRCLIB text found
# before is checked once more against the stricter title/artist match
LYRICS_MATCH_AT = 1_796_564_000_000  # 2026-12-06 12:13 UTC


_RECHECKED: set[str] = set()


def _lyrics_checked_at(s: Session, track_id: str) -> int | None:
    from ..db.models import FieldClock

    hlc = s.scalar(select(FieldClock.hlc).where(FieldClock.entity == "lyrics", FieldClock.entity_id == track_id,
                                                FieldClock.field == "source"))
    return int(hlc.split(".", 1)[0]) if hlc else None


@router.get("/lyrics/{track_id}")
def lyrics(track_id: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """`retry`: never looked up, or nothing synced and the last look is >30 days old — the UI then asks
    /refetch?auto=1 in the background (one lookup, cached responses), so opening a track is instant."""
    _own_track(s, app, track_id)
    ly = s.get(Lyrics, track_id)
    if ly is None:
        return {"kind": "none", "text": "", "offset_ms": 0, "source": None, "retry": True}
    retry = False
    if ly.kind in ("none", "plain"):
        at = _lyrics_checked_at(s, track_id)
        retry = at is not None and (now_ms() - at > LYRICS_RECHECK_MS or at < LYRICS_RULES_AT)
    elif ly.source == "lrclib":
        at = _lyrics_checked_at(s, track_id)
        # a «Поток» / «Слушать целиком» track is local and has no clock: checked once per Core run instead
        retry = at < LYRICS_MATCH_AT if at is not None else track_id not in _RECHECKED
    retry = retry or ly.kind != "none" and track_id not in _RECHECKED and starred(ly.lrc_text)  # Genius may have the words
    return {"kind": ly.kind, "text": ly.lrc_text, "offset_ms": ly.offset_ms, "source": ly.source, "retry": retry}


@router.post("/lyrics/{track_id}/refetch")
def lyrics_refetch(track_id: str, auto: bool = False, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """"Найти ещё раз" (bypasses the response cache); auto=1: the background re-check (uses it)."""
    from ..metadata.matcher import Matcher

    _own_track(s, app, track_id)
    s.commit()
    ly = s.get(Lyrics, track_id)
    if auto and ly is not None and ly.kind in ("synced", "word_synced") and starred(ly.lrc_text):
        Matcher(app).uncover(track_id)  # the timing is fine, only words are hidden
    else:
        Matcher(app).enrich(track_id, fresh=not auto, redo=True)
    _RECHECKED.add(track_id)
    s.expire_all()  # the row was written by another session
    r = lyrics(track_id, app, s)
    r["retry"] = False
    return r


class Offset(BaseModel):
    offset_ms: int


@router.put("/lyrics/{track_id}/offset")
def lyrics_offset(track_id: str, body: Offset, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    _own_track(s, app, track_id)
    ly = s.get(Lyrics, track_id)
    if ly is None:
        raise HTTPException(404)
    app.writer_for(s, ly).update(ly, offset_ms=body.offset_ms)
    return {"ok": True}


class LikeBody(BaseModel):
    value: int  # +1 | -1 | 0


@router.put("/likes/{track_id}")
def like(track_id: str, body: LikeBody, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    _own_track(s, app, track_id)
    w = app.writer(s)
    hlc = app.hlc.now()
    w.upsert(Like, {"user_id": app.user_id, "track_id": track_id}, value=max(-1, min(1, body.value)), hlc=hlc)
    t = s.get(Track, track_id)
    if body.value > 0 and t is not None and t.preview:  # a like takes a «Поток» find into the library
        from ..recs.cache import promote_in

        promote_in(app, s, t, w)
    return {"ok": True}


@router.get("/review")
def review(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    rows = query_tracks(s, app.user_id, (Track.match_status.in_(("review", "unmatched")),))
    notes = dict(s.execute(select(Track.id, Track.match_note).where(Track.id.in_([r["id"] for r in rows]))).all())
    for r in rows:
        r["proposal"] = json.loads(notes.get(r["id"]) or "null")
    return rows


@router.post("/review/{track_id}/accept")
def review_accept(track_id: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from ..metadata.matcher import Matcher
    from ..metadata.sources import Candidate

    t = _own_track(s, app, track_id)
    p = json.loads(t.match_note or "null")
    if not p or "title" not in p:
        raise HTTPException(400, "no proposal")
    m = Matcher(app)
    c = Candidate(source=p["source"], source_id=p["id"], title=p["title"], artists=p["artists"],
                  duration_ms=p["duration_ms"], album=p.get("album"), isrc=p.get("isrc"),
                  explicit=p.get("explicit"), cover_url=p.get("cover_url"))
    if p["source"] == "deezer":
        c = m.deezer.track(p["id"]) or c
    m.apply_candidate(s, app.writer(s), t, c, 1.0, p)
    app.writer(s).update(t, match_status="manual")
    s.commit()
    m.enrich(track_id)
    return {"ok": True}


@router.post("/review/{track_id}/keep")
def review_keep(track_id: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Keep own tags; take the track out of the queue."""
    app.writer(s).update(_own_track(s, app, track_id), match_status="manual")
    return {"ok": True}


@router.get("/library/info")
def info(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    total = s.scalar(select(func.coalesce(func.sum(File.size), 0)).join(Track, Track.file_hash == File.sha256_audio)
                     .where(Track.user_id == app.user_id, Track.deleted.is_(False))) or 0
    du = shutil.disk_usage(app.cfg.lib_root)
    statuses = dict(s.execute(select(Track.match_status, func.count()).where(
        Track.user_id == app.user_id, Track.deleted.is_(False)).group_by(Track.match_status)).all())
    return {"library_bytes": int(total), "disk_free": du.free, "disk_total": du.total,
            "low_space": du.free < du.total * 0.10, "library_root": str(app.cfg.lib_root),
            "match": statuses, "issues": s.scalar(select(func.count()).select_from(ImportIssue))}


@router.get("/library/file/{track_id}")
def file_path(track_id: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    t = _own_track(s, app, track_id)
    f = s.get(File, t.file_hash)
    return {"path": str(Path(app.cfg.lib_root) / f.path_rel) if f else None}


# ---------------------------------------------------------------- Core options shown in «Настройки»

_OPTIONS = ("lyrics_extra_sources", "artist_photos", "artist_photo_source", "mirrors_enabled", "listen_fallback", "beta_tester", "keep_playing", "keep_told", "global_keys")
_CHOICES = {"listen_fallback": ("ask", "play", "skip"), "artist_photo_source": ("genius", "deezer")}


@router.get("/settings")
def get_settings(app: App = Depends(get_app)):
    return {k: getattr(app.cfg, k) for k in _OPTIONS}


@router.patch("/settings")
def patch_settings(body: dict, request: Request, app: App = Depends(get_app)):
    for k, v in body.items():
        if k in _OPTIONS and isinstance(v, type(getattr(app.cfg, k))) and v in _CHOICES.get(k, (v,)):
            setattr(app.cfg, k, v)
    app.cfg.save()
    if "global_keys" in body and (desk := getattr(getattr(request.app.state, "player", None), "desk", None)):
        desk.keys(app.cfg.global_keys)
    return get_settings(app)


MAX_COVER_UPLOAD = 20 * 1024 * 1024


def _square_jpeg(data: bytes) -> bytes:
    """Any picture → a centred square JPEG of at most 1000 px, like the store covers."""
    from PIL import Image, ImageOps

    img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    side = min(img.size)
    img = img.crop(((img.width - side) // 2, (img.height - side) // 2, (img.width + side) // 2, (img.height + side) // 2))
    if side > 1000:
        img = img.resize((1000, 1000), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, "JPEG", quality=90)
    return out.getvalue()


def _set_album_cover(app: App, s: Session, album_id: str, cover: Cover | None) -> None:
    album = s.get(Album, album_id)
    if album is None or album.user_id != app.user_id or album.deleted:
        raise HTTPException(404, "альбома нет")
    w = app.writer(s)
    w.update(album, cover_file_hash=cover.hash if cover else None)
    # the accent of its tracks comes from the cover
    for t in s.scalars(select(Track).where(Track.album_id == album_id, Track.deleted.is_(False))):
        w.update(t, palette_json=cover.palette_json if cover else None)


@router.get("/albums/{album_id}/original")
def album_original(album_id: str, app: App = Depends(get_app)):
    """«Найти оригинал» (owner 2026-12-22): the catalog's release for each track of a re-uploaded single/album."""
    from ..library import original

    return {"tracks": original.find(app, album_id)}


class OriginalApply(BaseModel):
    picks: list[dict] = []
    plain: bool = False  # the rest is let go by its own tags


@router.post("/albums/{album_id}/original")
def album_original_apply(album_id: str, body: OriginalApply, app: App = Depends(get_app)):
    from ..library import original

    return {"album_id": original.apply(app, album_id, body.picks, body.plain)}


@router.put("/albums/{album_id}/cover")
async def album_cover_put(album_id: str, request: Request, app: App = Depends(get_app)):
    """«Сменить обложку…» (owner 2026-12-18: drowsyy «сбежим» / «jane - 200» had the «nwb+» picture from their folder,
    put there by an early import rule): the user's picture, on every device (synced like any cover)."""
    from ..library.covers import store_cover

    data = await request.body()
    if not data or len(data) > MAX_COVER_UPLOAD:
        raise HTTPException(413 if data else 400)
    try:
        data = _square_jpeg(data)
    except Exception as e:
        raise HTTPException(400, f"это не картинка: {e}") from e
    with app.db.session() as s:
        cover = store_cover(s, app.writer(s), app.cfg.covers_dir, data, "user")
        if cover is None:
            raise HTTPException(400, "это не картинка")
        _set_album_cover(app, s, album_id, cover)
        return {"ok": True, "cover": cover.hash}


@router.delete("/albums/{album_id}/cover")
def album_cover_delete(album_id: str, app: App = Depends(get_app)):
    """«Убрать обложку»: a wrong picture is worse than none."""
    with app.db.session() as s:
        _set_album_cover(app, s, album_id, None)
    return {"ok": True}
