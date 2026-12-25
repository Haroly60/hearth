"""«Поток» cache: new tracks are heard from here, never from the library (SPEC §10, feedback 2026-12-02).

A cached track is an ordinary Track row with preview=True, but written with LocalWriter: nothing goes to the
op-log, the file lies in <data>/cache/flow (File.path_rel is that absolute path — `lib_root / abs` == abs),
and the album / cover rows it needed are local too. Only a like or «Добавить в библиотеку» (`promote`) moves
the file into the library and publishes the rows. Hard limits: count, size, TTL; LRU (heard first).
Older buffer tracks (before 0009) were synced: they are handled the old way (tombstone + library file).
"""

from __future__ import annotations

import filecmp
import json
import logging
import os
import shutil
import threading
import time
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import complaints
from ..context import App
from ..db.ids import uuid7
from ..db.models import (
    Album,
    Complaint,
    Cover,
    FieldClock,
    File,
    FlowCache,
    FlowHistory,
    Lyrics,
    PlayEvent,
    Track,
)
from ..db.ops import Writer, is_published, now_ms, publish
from ..textio import read_json

log = logging.getLogger("hearth.flow")

HISTORY_MAX = 50
TTL_UNPLAYED_MS = 14 * 86_400_000  # taste moves on: an unheard find is dropped after two weeks
TTL_PLAYED_MS = 2 * 86_400_000  # heard and not added: kept a little (history ▶), then dropped
_lock = threading.RLock()


def cached_path(f: File) -> Path | None:
    p = Path(f.path_rel)
    return p if p.is_absolute() else None


def _ours(app: App, p: Path) -> bool:
    """Inside this data dir's cache. A copied data dir still names the files of the original (absolute paths):
    2026-12-07 a UI check on a copy deleted 14 files of the owner's real cache."""
    return p.resolve().is_relative_to(app.cfg.flow_cache_dir.resolve())


def _unlink(app: App, p: Path) -> None:
    if _ours(app, p) or p.is_relative_to(app.cfg.lib_root):
        try:
            p.unlink(missing_ok=True)
        except OSError as e:  # Windows: it is playing; `sweep` takes it later
            log.info("%s is in use: %s", p.name, e)


SWEEP_S = 3600


def sweep(app: App) -> int:
    """Files of the cache no track has any more: left where they were because they may have been playing."""
    if not app.cfg.flow_cache_dir.is_dir():
        return 0
    with app.db.session() as s:
        known = {Path(p).name for p in s.scalars(select(File.path_rel)) if Path(p).is_absolute()}
    n = 0
    for p in app.cfg.flow_cache_dir.iterdir():
        try:
            st = p.stat()
            # ctime as well: a file that has just come may carry an old mtime, its row is written a moment later
            if p.is_file() and p.name not in known and time.time() - max(st.st_mtime, st.st_ctime) > SWEEP_S:
                p.unlink()
                n += 1
        except OSError:
            continue
    return n


# ---------------------------------------------------------------- add to the library

def _into_library(app: App, t: Track, f: File, album: Album | None) -> bool:
    """A cached file (absolute path) comes to its library path. False: it is not there any more. It is copied, and the old one is swept
    away later: the song is added while it plays, and Windows moves no file that is open (owner 2026-12-25: «добавлено», and it
    was not); elsewhere a seek would open the old path again."""
    from ..library.paths import library_path

    src = cached_path(f)
    if src is None:
        return True
    artist = (album.artists_json[:1] if album and album.artists_json else t.artists_json[:1]) or ["Unknown Artist"]
    rel = library_path(artist[0], album.title if album else t.title, t.track_no, t.title, f.format)
    if (there := app.cfg.lib_root / rel).exists():
        if src.exists() and filecmp.cmp(src, there, shallow=False):  # copied by a try that failed half-way (before 2026-12-25)
            f.path_rel = rel
            return True
        base, ext = rel.rsplit(".", 1)
        rel = f"{base} [{f.sha256_audio[:8]}].{ext}"
    dst = app.cfg.lib_root / rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not src.exists():
        return False
    shutil.copy2(src, dst)
    if _ours(app, src):
        os.utime(src)  # an hour from now
    f.path_rel = rel
    return True


def promote_in(app: App, s: Session, t: Track, w: Writer | None = None) -> str | None:
    """Cached track → library: the file moves to its library path, every local row gets published. Returns the
    library track that now stands for the song: this one, or the copy already in the library it was folded into."""
    if t is None or t.deleted or not t.preview:
        return None
    w = w or app.writer(s)
    f = s.get(File, t.file_hash)
    album = s.get(Album, t.album_id) if t.album_id else None
    if f is not None:
        _into_library(app, t, f, album)  # local row: the new path is logged by publish below
    if f is not None:
        publish(w, f)
    if album is not None:
        if album.cover_file_hash and (c := s.get(Cover, album.cover_file_hash)) is not None:
            publish(w, c)
        publish(w, album)
    if (ly := s.get(Lyrics, t.id)) is not None:
        publish(w, ly)
    if is_published(s, t):  # pre-0009 buffer track
        w.update(t, preview=False, added_at=now_ms())
    else:  # publish logs the columns as they are: set the library values first
        t.preview = False
        t.added_at = now_ms()
        publish(w, t)
    if (fc := s.get(FlowCache, t.id)) is not None:
        s.delete(fc)
    return _fold_into_twin(app, s, w, t, f) or t.id


def _fold_into_twin(app: App, s: Session, w: Writer, t: Track, f: File | None) -> str | None:
    """The song is in the library already (owner 2026-12-22: a second cached copy of THRILL PILL «Не еби мозги» got
    its file swapped by «Не та версия», then joined the library next to the first one — the album showed it twice).
    This copy folds into that track (likes, playlists, plays move over). The file goes with it when the user confirmed
    this version («Не та версия» → «Да») or the library copy has no file on this device."""
    from ..library.dedup import merge_tracks, same_song

    s.flush()
    twin_id = same_song(s, app.user_id, t.title, list(t.artists_json or []), t.duration_ms or 0, t.isrc,
                        str(t.deezer_id) if t.deezer_id else None, lambda _f: True)
    if twin_id is None or twin_id == t.id:
        return None
    twin = s.get(Track, twin_id)
    tf = s.get(File, twin.file_hash) if twin.file_hash else None
    gone = tf is None or tf.deleted or not (app.cfg.lib_root / tf.path_rel).exists()
    if f is not None and twin.file_hash != t.file_hash and (complaints.confirmed(s, t.id) or gone):
        w.update(twin, file_hash=t.file_hash, duration_ms=t.duration_ms, explicit=t.explicit,
                 version_type=t.version_type)
    merge_tracks(s, w, app.user_id, twin.id, [t.id])
    for c in s.scalars(select(Complaint).where(Complaint.track_id == t.id)):
        c.track_id = twin.id  # its answer is about the track that stays
    return twin.id


def republish_lost(app: App) -> int:
    """Library tracks whose rows never left this device (owner 2026-12-10: 8 tracks added on the PC were only
    skeletons on the laptop): a cached track had a change logged before it joined the library, `publish` took it
    for shared and sent only preview / added_at. Their rows go out now, as on a normal promote.
    Also a library track whose file never went out, or still lies in the «Поток» cache (an absolute path means
    nothing on another device): the file moves into the library first (2026-12-10: «Surname» reached the laptop
    without its file — the first repair sent the track and skipped the cache path)."""
    from pathlib import Path as _P

    with app.db.session() as s:
        shared = select(FieldClock.entity_id).where(FieldClock.entity == "tracks", FieldClock.field == "id")
        files_out = select(FieldClock.entity_id).where(FieldClock.entity == "files", FieldClock.field == "sha256_audio")
        lib = select(Track).where(Track.user_id == app.user_id, Track.preview.is_(False), Track.deleted.is_(False),
                                  Track.title != "", Track.file_hash != "")
        lost = list(s.scalars(lib.where(Track.id.not_in(shared))))
        seen = {t.id for t in lost}
        lost += [t for t in s.scalars(lib.join(File, File.sha256_audio == Track.file_hash)
                                      .where(File.sha256_audio.not_in(files_out) | File.path_rel.like("/%")
                                             | File.path_rel.like("_:%")))
                 if t.id not in seen]
        w = app.writer(s)
        for t in lost:
            f = s.get(File, t.file_hash)
            album = s.get(Album, t.album_id) if t.album_id else None
            if f is not None and not _into_library(app, t, f, album):
                log.warning("republish: the file of «%s» is gone from the cache (%s)", t.title, f.path_rel)
            if f is not None and not _P(f.path_rel).is_absolute():  # a cache path means nothing on another device
                if not publish(w, f):
                    w.update(f, path_rel=f.path_rel)  # out already, with the cache path
            if album is not None:
                if album.cover_file_hash and (c := s.get(Cover, album.cover_file_hash)) is not None:
                    publish(w, c)
                publish(w, album)
            if (ly := s.get(Lyrics, t.id)) is not None:
                publish(w, ly)
            publish(w, t)
            log.info("republished «%s» (its rows had not reached the other devices)", t.title)
    return len(lost)


def promote(app: App, track_id: str) -> str | None:
    """Returns the library track that now stands for the song (see promote_in), None when nothing changed."""
    with _lock, app.db.session() as s:
        t = s.get(Track, track_id)
        if t is None or t.user_id != app.user_id:
            return None
        kept = promote_in(app, s, t)
    if kept:  # MBID + lyrics now that it is a library track (network: not in the request)
        def enrich():
            try:
                from ..metadata.matcher import Matcher

                Matcher(app).enrich(kept)
            except Exception as e:
                log.warning("enrich after promote: %s", e)
            if kept != track_id:
                return  # folded into the library's copy: that one was checked when it came
            try:
                verify_heard(app, track_id)
            except Exception as e:
                log.warning("verify after promote: %s", e)

        threading.Thread(target=enrich, name="promote-enrich", daemon=True).start()
    return kept


def verify_heard(app: App, track_id: str) -> None:
    """A track heard through «Слушать целиком» skipped the version comparison (it had to start soon): kept with ♥,
    it gets the comparison now, in the background (ingest origin «verify»)."""
    from sqlalchemy import select

    from ..db.models import IngestItem
    from ..ingest.canon import Canon
    from ..ingest.pipeline import cand_key, queue_verify

    with app.db.session() as s:
        it = s.scalar(select(IngestItem).where(IngestItem.track_id == track_id, IngestItem.origin == "listen")
                      .order_by(IngestItem.created_at.desc()).limit(1))
        if it is None or not it.canon_json or not it.candidate_json:
            return
        canon = Canon.from_json(it.canon_json)
        if not canon.extra.get("sensitive") or canon.extra.get("direct"):
            return
        if any(t.get("cross_check") for t in (it.candidate_json.get("tried") or [])):
            return  # compared before it played (every listen is since 2026-12-05)
        have, score = cand_key(it.candidate_json), it.score or 0
    queue_verify(app, canon, track_id, have, score)  # the ingest worker looks for queued items every 30 s


# ---------------------------------------------------------------- drop from the cache

def evict_in(app: App, s: Session, t: Track) -> None:
    """Remove a cached track with everything only it needed (file, local album / cover / lyrics)."""
    if t.deleted or not t.preview or complaints.holds(s, t.id):
        return
    if is_published(s, t):
        # pre-0009 buffer track: it was synced, and another device may already have kept it (its
        # preview=false may simply not have arrived yet — 2026-12-02 four kept tracks were lost this way).
        # Never tombstone it automatically; its FlowCache row stays, so a heard one is not offered again.
        return
    if (fc := s.get(FlowCache, t.id)) is not None:
        s.delete(fc)
    album_id, file_hash = t.album_id, t.file_hash
    if (ly := s.get(Lyrics, t.id)) is not None and not is_published(s, ly):
        s.delete(ly)
    s.delete(t)
    s.flush()
    f = s.get(File, file_hash)
    if f is not None and not s.scalar(select(func.count()).select_from(Track).where(Track.file_hash == file_hash)):
        p = cached_path(f) or app.cfg.lib_root / f.path_rel
        if not is_published(s, f):
            _unlink(app, p)
            s.delete(f)
    album = s.get(Album, album_id) if album_id else None
    if album is not None and not is_published(s, album) and not s.scalar(
            select(func.count()).select_from(Track).where(Track.album_id == album_id)):
        cover_hash = album.cover_file_hash
        s.delete(album)
        s.flush()
        c = s.get(Cover, cover_hash) if cover_hash else None
        if c is not None and not is_published(s, c) and not s.scalar(
                select(func.count()).select_from(Album).where(Album.cover_file_hash == cover_hash)):
            (app.cfg.covers_dir / c.path_rel).unlink(missing_ok=True)
            s.delete(c)


def evict(app: App, track_id: str) -> None:
    with _lock, app.db.session() as s:
        t = s.get(Track, track_id)
        if t is not None and t.user_id == app.user_id:
            evict_in(app, s, t)


def in_player(app: App) -> set[str]:
    """What is in the queue, as the player itself has written it down. The service knows only what a wave has asked with: nothing after a
    start, and not the track that stands on pause when its wave is switched off (owner 2026-12-25: it was skipped, its file was gone)."""
    try:
        d = json.loads(read_json(app.cfg.data_dir / "player.json")["hearth.player.v1"])
        return {x for x in d["queue"] if isinstance(x, str)}
    except (OSError, ValueError, KeyError, TypeError):
        return set()


KEEP_SKIPPED = 10


def drop_skipped(app: App) -> None:
    """Finds skipped early go, but not at once: ⏮ brings the last ones back (owner 2026-12-25: «файла нет на этом устройстве»)."""
    keep = in_player(app)
    with _lock, app.db.session() as s:
        old = s.scalars(select(Track).join(FlowHistory, FlowHistory.track_id == Track.id)
                        .where(Track.user_id == app.user_id, FlowHistory.user_id == app.user_id, FlowHistory.event.in_(("skip", "dislike")),
                               Track.preview.is_(True), Track.deleted.is_(False))
                        .order_by(FlowHistory.played_at.desc()).offset(KEEP_SKIPPED))
        for t in list(old):
            if t.id not in keep:
                evict_in(app, s, t)


def search_again(app: App, h: FlowHistory) -> str:
    """A find that is gone from the cache, and the user wants it: looked for anew, for the library. The ingest item's id."""
    from ..ingest.canon import Canon
    from ..ingest.pipeline import new_item

    canon = Canon(title=h.title, artists=list(h.artists_json or []), duration_ms=h.duration_ms, album=h.album,
                  deezer_id=str(h.deezer_id) if h.deezer_id else None, source="deezer")
    return new_item(app, canon.query_text, origin="search", canon=canon)


# ---------------------------------------------------------------- bookkeeping

def register(s: Session, t: Track, size: int) -> None:
    s.merge(FlowCache(track_id=t.id, size=size, added_at=now_ms(), played_at=None))


def swapped(app: App, s: Session, t: Track, old_hash: str) -> None:
    """Another file under the same cached track: the old one goes (nothing else would ever remove it)."""
    s.flush()
    f = s.get(File, t.file_hash)
    if (fc := s.get(FlowCache, t.id)) is not None and f is not None:
        fc.size = f.size
    old = s.get(File, old_hash) if old_hash != t.file_hash else None
    if old is None or is_published(s, old) or s.scalar(
            select(func.count()).select_from(Track).where(Track.file_hash == old_hash)):
        return
    if (p := cached_path(old)) is not None:
        _unlink(app, p)
        s.delete(old)


def heard(app: App, track_id: str, event: str) -> None:
    """A cached track was heard in «Поток»: mark it (LRU goes for it first) and write the history ring."""
    with _lock, app.db.session() as s:
        t = s.get(Track, track_id)
        if t is None or t.user_id != app.user_id or not t.preview:
            return
        fc = s.get(FlowCache, track_id)
        if fc is None:
            f = s.get(File, t.file_hash)
            fc = FlowCache(track_id=track_id, size=f.size if f else 0, added_at=t.added_at or now_ms())
            s.add(fc)
        fc.played_at = now_ms()
        _history(s, app.user_id, t, event)


def _history(s: Session, user_id: str, t: Track, event: str) -> None:
    album = s.get(Album, t.album_id) if t.album_id else None
    old = s.scalar(select(FlowHistory).where(FlowHistory.user_id == user_id, FlowHistory.track_id == t.id))
    if old is not None:  # one line per track: the latest listen
        old.event, old.played_at = event, now_ms()
    else:
        s.add(FlowHistory(id=uuid7(), user_id=user_id, track_id=t.id, deezer_id=t.deezer_id, title=t.title,
                          artists_json=list(t.artists_json or []), album=album.title if album else None,
                          cover_hash=album.cover_file_hash if album else None, duration_ms=t.duration_ms,
                          event=event, played_at=now_ms()))
    s.flush()
    extra = list(s.scalars(select(FlowHistory).where(FlowHistory.user_id == user_id)
                           .order_by(FlowHistory.played_at.desc()).offset(HISTORY_MAX)))
    for h in extra:
        s.delete(h)


def history(app: App) -> list[dict]:
    with app.db.session() as s:
        rows = list(s.scalars(select(FlowHistory).where(FlowHistory.user_id == app.user_id)
                              .order_by(FlowHistory.played_at.desc()).limit(HISTORY_MAX)))
        live = {t.id: t for t in s.scalars(select(Track).where(
            Track.id.in_([r.track_id for r in rows if r.track_id]), Track.deleted.is_(False)))}
        out = []
        for r in rows:
            t = live.get(r.track_id)
            state = "library" if t is not None and not t.preview else "cached" if t is not None else "gone"
            out.append({"id": r.id, "track_id": r.track_id if t is not None else None, "deezer_id": r.deezer_id,
                        "title": r.title, "artists": r.artists_json, "album": r.album, "cover": r.cover_hash,
                        "duration_ms": r.duration_ms, "event": r.event, "played_at": r.played_at, "state": state})
        return out


def unplayed_count(app: App) -> int:
    with app.db.session() as s:
        played = select(FlowCache.track_id).where(FlowCache.played_at.is_not(None))
        return s.scalar(select(func.count()).select_from(Track).where(
            Track.user_id == app.user_id, Track.preview.is_(True), Track.deleted.is_(False),
            Track.id.not_in(played))) or 0


def played_ids(s: Session) -> set[str]:
    """Heard finds. `played_at` is this device's own; the finds of before 0009 are on every device, and what was heard on the
    other one came again and again here (owner 2026-12-24: Kizaru, three weeks): the plays are synced, they say it."""
    here = s.scalars(select(FlowCache.track_id).where(FlowCache.played_at.is_not(None)))
    anywhere = s.scalars(select(PlayEvent.track_id).join(Track, Track.id == PlayEvent.track_id).where(Track.preview.is_(True)).distinct())
    return {*here, *anywhere}


def offered(app: App, ids: list[str]) -> None:
    """These went into the queue. Most queues are not heard to the end: without this the same finds came first in every wave."""
    with _lock, app.db.session() as s:
        for fc in s.scalars(select(FlowCache).where(FlowCache.track_id.in_(ids), FlowCache.played_at.is_(None))):
            fc.offered += 1


def offers(s: Session) -> dict[str, int]:
    return dict(s.execute(select(FlowCache.track_id, FlowCache.offered).where(FlowCache.offered > 0)).all())


def usage(app: App) -> dict:
    with app.db.session() as s:
        rows = _rows(s, app.user_id)
    return {"tracks": len(rows), "bytes": sum(sz for _, sz, _, _ in rows),
            "unplayed": sum(1 for *_, p in rows if p is None),
            "limit_tracks": app.cfg.flow_cache_tracks, "limit_bytes": app.cfg.flow_cache_mb * 1_048_576}


def _rows(s: Session, user_id: str) -> list[tuple[str, int, int, int | None]]:
    """(track id, size, added_at, played_at) of every live cached track (pre-0009 ones too)."""
    synced = select(FieldClock.entity_id).where(FieldClock.entity == "tracks", FieldClock.entity_id == Track.id)
    q = (select(Track.id, File.size, Track.added_at, FlowCache.size, FlowCache.added_at, FlowCache.played_at)
         .outerjoin(File, File.sha256_audio == Track.file_hash)
         .outerjoin(FlowCache, FlowCache.track_id == Track.id)
         .where(Track.user_id == user_id, Track.preview.is_(True), Track.deleted.is_(False),
                ~synced.exists()))  # only the local cache; old synced buffer tracks are left alone
    return [(tid, csize or fsize or 0, cadded or tadded or 0, played) for tid, fsize, tadded, csize, cadded, played
            in s.execute(q)]


def enforce(app: App, keep: set[str] | None = None) -> int:
    """Apply the limits: TTL, then size and count — heard tracks go first, then the oldest unheard.
    `keep`: ids the player has queued right now (never dropped from under it)."""
    keep = (keep or set()) | in_player(app)
    now = now_ms()
    limit_b = app.cfg.flow_cache_mb * 1_048_576
    limit_n = app.cfg.flow_cache_tracks
    dropped = 0
    with _lock, app.db.session() as s:
        rows = _rows(s, app.user_id)
        gone = set()  # the file is not there any more: it cannot play and only takes the place of one that can
        for tid, *_ in rows:
            f = s.get(File, s.get(Track, tid).file_hash)
            if tid not in keep and f is not None and (p := cached_path(f)) is not None and not p.exists():
                gone.add(tid)
        # order of eviction: heard (oldest listen first), then unheard (oldest first)
        rows.sort(key=lambda r: (r[0] not in gone, r[3] is None, r[3] or r[2]))
        total_b = sum(r[1] for r in rows)
        total_n = len(rows)
        for tid, size, added, played in rows:
            if tid in keep:
                continue
            expired = (played is not None and now - played > TTL_PLAYED_MS) or (
                played is None and now - added > TTL_UNPLAYED_MS)
            if tid not in gone and not expired and total_b <= limit_b and total_n <= limit_n:
                continue
            t = s.get(Track, tid)
            if t is not None:
                evict_in(app, s, t)
                dropped += 1
                total_b -= size
                total_n -= 1
    if dropped:
        log.info("flow cache: dropped %d", dropped)
    sweep(app)
    return dropped


def room(app: App) -> int:
    """How many more tracks the cache may take now (count and size, ~8 MB per new track assumed)."""
    u = usage(app)
    by_size = (u["limit_bytes"] - u["bytes"]) // (8 * 1_048_576)
    return max(0, min(u["limit_tracks"] - u["unplayed"], by_size))


def to_playlist_guard(app: App, s: Session, track_ids: list[str]) -> list[str]:
    """A cached track put into a playlist is a decision to keep it: it joins the library. Returns the ids to put
    in (a copy of a song the library has is folded into that track)."""
    swap = {}
    for t in s.scalars(select(Track).where(Track.id.in_(track_ids), Track.preview.is_(True))):
        swap[t.id] = promote_in(app, s, t) or t.id
    return list(dict.fromkeys(swap.get(x, x) for x in track_ids))

