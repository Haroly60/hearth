from __future__ import annotations

import re

_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def sanitize(part: str, limit: int = 100) -> str:
    part = _BAD.sub("_", part).strip(" .")
    return (part[:limit].rstrip(" .") or "_")


def library_path(artist: str, album: str, track_no: int | None, title: str, ext: str) -> str:
    """Deterministic relative path: Artist/Album/NN - Title.ext (SPEC §3.2)."""
    nn = f"{track_no:02d} - " if track_no else ""
    return f"{sanitize(artist)}/{sanitize(album)}/{sanitize(nn + title, 140)}.{ext}"
