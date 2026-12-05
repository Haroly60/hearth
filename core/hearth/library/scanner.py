"""Import pipeline, local stage (SPEC §5 steps 1-2): hash -> dedupe -> tags -> file into library -> DB.
Network enrichment (matching, covers, lyrics) and loudness run as separate resumable stages."""

from __future__ import annotations

import os
import shutil
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.ids import uuid7
from ..db.models import Album, Cover, File, ImportIssue, ImportSource, Lyrics, Track
from ..db.ops import Writer, now_ms, publish
from .covers import store_cover
from .dedup import canon_artists, name_key
from .paths import library_path
from .probe import AUDIO_EXTS, AudioInfo, ProbeError, audio_hash, probe, to_flac
from .tags import Tags, read_tags


@dataclass
class ScanReport:
    seen: int = 0
    unchanged: int = 0
    added: int = 0
    duplicates: int = 0
    errors: list[tuple[str, str]] = field(default_factory=list)

    def summary(self) -> str:
        return (f"seen={self.seen} unchanged={self.unchanged} added={self.added} "
                f"duplicates={self.duplicates} errors={len(self.errors)}")


@dataclass
class _Prepared:
    path: Path
    stat: os.stat_result
    info: AudioInfo | None = None
    hash: str | None = None
    tags: Tags | None = None
    error: str | None = None


def _prepare(path: Path) -> _Prepared:
    st = path.stat()
    p = _Prepared(path, st)
    try:
        p.info = probe(path)
        p.hash = audio_hash(path)
        p.tags = read_tags(path)
    except (ProbeError, OSError) as e:
        p.error = str(e)
    except Exception as e:  # a broken file must never stop the import
        p.error = f"{type(e).__name__}: {e}"

    return p


def iter_audio(root: Path):
    for dirpath, _, names in os.walk(root):
        for n in sorted(names):
            if Path(n).suffix.lower() in AUDIO_EXTS:
                yield Path(dirpath) / n


def _place_file(app: App, src: Path, rel: str, info: AudioInfo) -> None:
    dst = app.cfg.lib_root / rel
    if dst.exists():
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    if info.needs_flac:
        to_flac(src, dst)
        return
    if app.cfg.import_mode == "link":
        try:
            os.link(src, dst)
            return
        except OSError:
            pass
    tmp = dst.with_name(dst.name + ".part")
    shutil.copy2(src, tmp)
    tmp.replace(dst)


def _unique_rel(app: App, s: Session, rel: str, h: str) -> str:
    base, ext = rel.rsplit(".", 1)
    cand = rel
    if (app.cfg.lib_root / cand).exists() or s.scalar(select(File).where(File.path_rel == cand)):
        cand = f"{base} [{h[:8]}].{ext}"
    return cand


# find-or-create must see albums created by other threads: the matcher writes from a thread pool and
# each thread has its own session — without this, one album became 12 albums with the same name.
ALBUM_LOCK = threading.RLock()


def find_or_create_album(s: Session, w: Writer, user_id: str, title: str, artists: list[str],
                         year: int | None) -> Album:
    artists = canon_artists(s, user_id, artists)
    key_artist = name_key(artists[0]) if artists else ""
    # compared in Python: SQLite lower() folds ASCII only, so «Любовь и Ракеты, Ч.1» never matched itself and every
    # track of the album made its own album (2026-12-05)
    want = title.casefold()
    for a in s.scalars(select(Album).where(Album.user_id == user_id, Album.deleted.is_(False)).order_by(Album.id)):
        if a.title.casefold() != want:
            continue
        if (name_key(a.artists_json[0]) if a.artists_json else "") == key_artist:
            if publish(w, a) and a.cover_file_hash and (c := s.get(Cover, a.cover_file_hash)) is not None:
                publish(w, c)  # the album was only in the «Поток» cache so far
            if year and not a.year:
                w.update(a, year=year)
            return a
    return w.create(Album, id=uuid7(), user_id=user_id, title=title, artists_json=artists, year=year)


def import_prepared(app: App, s: Session, p: _Prepared, report: ScanReport) -> None:
    w = app.writer(s)
    uid = app.user_id
    assert p.info and p.hash and p.tags
    t = p.tags
    file = s.get(File, p.hash)
    ext = "flac" if p.info.needs_flac else p.info.format
    album_artists = t.album_artists or t.artists[:1]
    album_title = t.album or t.title
    if file is None:
        rel = _unique_rel(app, s, library_path(album_artists[0], album_title, t.track_no, t.title, ext), p.hash)
        _place_file(app, p.path, rel, p.info)
        stored_hash = p.hash
        if p.info.needs_flac:  # identity is the hash of what we actually store
            stored_hash = audio_hash(app.cfg.lib_root / rel)
            p.info = probe(app.cfg.lib_root / rel)
        file = s.get(File, stored_hash) or w.create(
            File, sha256_audio=stored_hash, size=(app.cfg.lib_root / rel).stat().st_size, format=ext,
            codec=p.info.codec, bitrate=p.info.bitrate, sample_rate=p.info.sample_rate, lossless=p.info.lossless,
            duration_ms=p.info.duration_ms, path_rel=rel, added_at=now_ms())
    existing = s.scalar(select(Track).where(Track.user_id == uid, Track.file_hash == file.sha256_audio))
    s.merge(ImportSource(source_path=str(p.path), mtime_ns=p.stat.st_mtime_ns, size=p.stat.st_size,
                         file_hash=file.sha256_audio))
    if existing is not None:
        if existing.preview:  # the same file sat in the «Поток» cache: now it is the user's
            from ..recs.cache import promote_in

            promote_in(app, s, existing, w)
        report.duplicates += 1
        return
    album = find_or_create_album(s, w, uid, album_title, album_artists, t.year)
    palette = None
    picture, source = t.picture, "embedded"
    if not picture:
        from .folder_covers import find_folder_cover

        img = find_folder_cover(p.path, [album_title, t.title])
        if img is not None:
            picture, source = img.read_bytes(), "folder"
    if picture:
        cover = store_cover(s, w, app.cfg.covers_dir, picture, source)
        if cover is not None:
            palette = cover.palette_json
            if album.cover_file_hash is None:
                w.update(album, cover_file_hash=cover.hash)
    track = w.create(
        Track, id=uuid7(), user_id=uid, file_hash=file.sha256_audio, title=t.title, artists_json=canon_artists(s, uid, t.artists),
        album_id=album.id, track_no=t.track_no, disc_no=t.disc_no, duration_ms=p.info.duration_ms,
        genre=t.genre, isrc=t.isrc, palette_json=palette, match_status="none", added_at=now_ms())
    if t.lyrics and t.lyrics.strip():
        kind = "synced" if "[00:" in t.lyrics else "plain"
        w.create(Lyrics, track_id=track.id, kind=kind, source="embedded", lrc_text=t.lyrics, offset_ms=0)
    report.added += 1


def scan(app: App, root: Path, workers: int = 8, progress: Callable[[int, int], None] | None = None) -> ScanReport:
    """Import every audio file under root. Idempotent: unchanged files (same mtime+size) are skipped,
    known audio hashes are never duplicated."""
    report = ScanReport()
    root = root.expanduser().resolve()
    paths = list(iter_audio(root))
    report.seen = len(paths)
    with app.db.session() as s:
        known = {r.source_path: r for r in s.scalars(select(ImportSource))}
    todo = []
    for p in paths:
        k = known.get(str(p))
        st = p.stat()
        if k and k.mtime_ns == st.st_mtime_ns and k.size == st.st_size:
            report.unchanged += 1
        else:
            todo.append(p)
    done = 0
    with ThreadPoolExecutor(workers) as pool:
        batch: list[_Prepared] = []
        for prep in pool.map(_prepare, todo):
            batch.append(prep)
            if len(batch) >= 50:
                _commit(app, batch, report)
                done += len(batch)
                batch = []
                if progress:
                    progress(done, len(todo))
        if batch:
            _commit(app, batch, report)
            done += len(batch)
            if progress:
                progress(done, len(todo))
    return report


def _commit(app: App, batch: list[_Prepared], report: ScanReport) -> None:
    with app.db.session() as s:
        for p in batch:
            if p.error:
                report.errors.append((str(p.path), p.error))
                s.add(ImportIssue(id=uuid7(), source_path=str(p.path), stage="probe", message=p.error, at=now_ms()))
                continue
            try:
                with s.begin_nested():
                    import_prepared(app, s, p, report)
            except Exception as e:  # one bad file must not kill the import
                report.errors.append((str(p.path), repr(e)))
                s.add(ImportIssue(id=uuid7(), source_path=str(p.path), stage="import", message=repr(e), at=now_ms()))
