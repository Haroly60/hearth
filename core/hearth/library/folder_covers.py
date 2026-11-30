"""Cover art from image files next to the source audio (cover.jpg, folder.jpg, <album>.jpg, ...)."""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path

from sqlalchemy import select

from ..context import App
from ..db.models import Album, ImportSource, Track
from ..metadata.normalize import norm
from .covers import store_cover

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
GENERIC = {"cover", "folder", "front", "album", "albumart", "albumartsmall"}


def find_folder_cover(audio: Path, names: Iterable[str]) -> Path | None:
    folder = audio.parent
    try:
        images = [p for p in folder.iterdir() if p.suffix.lower() in IMAGE_EXTS and p.is_file()]
    except OSError:
        return None
    if not images:
        return None
    wanted = {norm(n) for n in names if n}
    for img in images:  # named after the album or track: "nwb+.jpg", "паранойя.jpg"
        if norm(img.stem) and norm(img.stem) in wanted:
            return img
    for img in images:
        if img.stem.lower() in GENERIC:
            return img
    audio_count = sum(1 for p in folder.iterdir() if p.suffix.lower() in {".mp3", ".m4a", ".opus", ".flac", ".ogg"})
    # a single image in a real album folder is that album's cover; in a dump folder it's anyone's guess
    if len(images) == 1 and folder.name and norm(folder.name) in wanted and audio_count > 0:
        return images[0]
    return None


def backfill(app: App) -> int:
    """Give albums without a cover the image found next to any of their source files."""
    added = 0
    with app.db.session() as s:
        w = app.writer(s)
        sources: dict[str, list[str]] = {}
        for src in s.scalars(select(ImportSource)):
            sources.setdefault(src.file_hash, []).append(src.source_path)
        albums = s.scalars(select(Album).where(Album.user_id == app.user_id, Album.cover_file_hash.is_(None),
                                               Album.deleted.is_(False))).all()
        for album in albums:
            tracks = s.scalars(select(Track).where(Track.album_id == album.id, Track.deleted.is_(False))).all()
            for t in tracks:
                img = next((c for p in sources.get(t.file_hash, [])
                            if (c := find_folder_cover(Path(p), [album.title, t.title]))), None)
                if img is None:
                    continue
                cover = store_cover(s, w, app.cfg.covers_dir, img.read_bytes(), "folder")
                if cover is None:
                    continue
                w.update(album, cover_file_hash=cover.hash)
                for tt in tracks:
                    if not tt.palette_json:
                        w.update(tt, palette_json=cover.palette_json)
                added += 1
                break
    return added
