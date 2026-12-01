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
