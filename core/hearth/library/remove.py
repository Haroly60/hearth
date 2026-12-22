"""Removing tracks for good: the track (tombstone, syncs), its library file when nothing else uses it,
and albums left empty. The user's original in ~/Music is never touched (the library copy is a hardlink)."""

from __future__ import annotations

from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import Album, File, ImportSource, PendingDelete, SyncPeer, Track


def remove_tracks(s: Session, app: App, ids: list[str]) -> int:
    from ..sync import store

    w = app.writer(s)
    n = 0
    albums: set[str] = set()
    files: set[str] = set()
    for tid in ids:
        t = s.get(Track, tid)
        if t is None or t.user_id != app.user_id or t.deleted:
            continue
        w.delete(t)
        s.query(PendingDelete).filter(PendingDelete.track_id == tid).delete()
        albums.add(t.album_id) if t.album_id else None
        files.add(t.file_hash)
        n += 1
    s.flush()
    for aid in albums:
        left = s.scalar(select(Track.id).where(Track.album_id == aid, Track.deleted.is_(False)).limit(1))
        a = s.get(Album, aid)
        if left is None and a is not None and not a.deleted:
            w.delete(a)
    orphans = {f.sha256_audio: f for f in store.orphan_files(s)}
    for h in files:
        if h in orphans:
            store.remove_file(app.cfg.lib_root, orphans[h])
    return n


def missing(s: Session, app: App) -> list[dict]:
    """Tracks whose audio is gone: the library file was deleted, or the original was removed from the
    music folder it was imported from. A node paired with a hub just has not downloaded some files yet —
    that is not "gone", so there only originals count."""
    paired_node = app.cfg.role != "hub" and s.scalar(select(SyncPeer.device_id).limit(1)) is not None
    sources: dict[str, list[str]] = {}
    for src, h in s.execute(select(ImportSource.source_path, ImportSource.file_hash)):
        sources.setdefault(h, []).append(src)
    out = []
    for t, f in s.execute(select(Track, File).join(File, File.sha256_audio == Track.file_hash)
                          .where(Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False))):
        lib_missing = not (app.cfg.lib_root / f.path_rel).exists()
        srcs = sources.get(f.sha256_audio, [])
        src_missing = bool(srcs) and not any(Path(p).exists() for p in srcs)
        if (lib_missing and not paired_node) or src_missing:
            out.append({"id": t.id, "title": t.title, "artists": t.artists_json,
                        "reason": "файл удалён из папки с музыкой" if src_missing else "файла нет в библиотеке",
                        "path": srcs[0] if src_missing else f.path_rel})
    return out


def _deleted_at(s: Session, tid: str) -> tuple[int, str]:
    """(ms, device id) of the track's «deleted» stamp."""
    from ..db.models import FieldClock

    c = s.get(FieldClock, ("tracks", tid, "deleted"))
    if c is None:
        return 0, ""
    parts = c.hlc.split(".")
    return int(parts[0]), parts[-1]


def trash(s: Session, app: App) -> list[dict]:
    """«Удалённые»: tracks the user deleted in the last 30 days, on any device, that can still come back."""
    from ..db.models import Cover, Device, FieldClock
    from ..db.ops import now_ms
    from ..sync.store import TRASH, TRASH_DAYS

    edge = now_ms() - TRASH_DAYS * 86_400_000
    live = select(Track.file_hash).where(Track.user_id == app.user_id, Track.deleted.is_(False), Track.file_hash.is_not(None))
    out, seen = [], set()
    # the 30 days are picked by the database: the HLC starts with the time, zero-padded (it was every deleted track
    # ever, ~1300 full rows, on each look at the library — 2026-12-22)
    rows = s.execute(select(Track.id, File.sha256_audio, File.path_rel, FieldClock.hlc)
                     .join(FieldClock, (FieldClock.entity == "tracks") & (FieldClock.entity_id == Track.id)
                           & (FieldClock.field == "deleted"))
                     .outerjoin(File, File.sha256_audio == Track.file_hash)
                     .where(Track.user_id == app.user_id, Track.deleted.is_(True), Track.preview.is_(False),
                            Track.merged_into.is_(None), FieldClock.hlc >= f"{edge:015d}",
                            File.sha256_audio.not_in(live)))
    for tid, sha, rel, hlc in rows:
        if sha is None or sha in seen:
            continue  # a duplicate folded into a track that is still here, or one row of several of one file
        parts = hlc.split(".")
        at, dev = int(parts[0]), parts[-1]
        if not rel or Path(rel).is_absolute():
            continue
        if not ((app.cfg.lib_root / TRASH / rel).exists() or (app.cfg.lib_root / rel).exists()):
            continue  # nothing to bring back on this device (a version called wrong, or already emptied)
        seen.add(sha)
        d = s.get(Device, dev)
        t = s.get(Track, tid)
        title, artists, dur, album_id = t.title, t.artists_json, t.duration_ms, t.album_id
        a = s.get(Album, album_id) if album_id else None
        cover = s.get(Cover, a.cover_file_hash) if a is not None and a.cover_file_hash else None
        out.append({"id": tid, "title": title, "artists": artists, "album": a.title if a else None,
                    "cover": cover.hash if cover else None, "duration_ms": dur, "deleted_at": at,
                    "device": d.name if d else None, "here": dev == app.identity.device_id})
    return sorted(out, key=lambda r: -r["deleted_at"])


def restore_tracks(s: Session, app: App, ids: list[str]) -> int:
    """«Вернуть»: the track comes back on every device (a fresh stamp wins), with its album and file."""
    from ..sync import store

    w = app.writer(s)
    n = 0
    for tid in ids:
        t = s.get(Track, tid)
        if t is None or t.user_id != app.user_id or not t.deleted or t.merged_into:
            continue
        w.update(t, deleted=False)
        a = s.get(Album, t.album_id) if t.album_id else None
        if a is not None and a.deleted:
            w.update(a, deleted=False)
        n += 1
    s.flush()
    store.untrash(s, app.cfg.lib_root)
    return n


def apply_held(app: App) -> int:
    """Deletes from another device that waited for a confirmation (until 2026-12-12) are the user's decisions:
    they apply now, into the trash like any other."""
    with app.db.session() as s:
        ids = [p.track_id for p in s.query(PendingDelete)]
        n = remove_tracks(s, app, ids) if ids else 0
        s.query(PendingDelete).delete()
        s.commit()
    return n
