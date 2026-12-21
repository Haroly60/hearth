"""Artist photos (task 4.1): optional, on demand, cached on disk; a photo the user uploads always wins.

Files in <data>/artists/: <key>.user.webp (uploaded), <key>.webp (Deezer), <key>.none (looked up, nothing —
its mtime is when). key = dedup.name_key, so spellings of one artist share a photo. Everything is re-encoded
(square crop, ≤250 px from the network / ≤500 px uploaded, WebP q80): no EXIF, ~15–30 KB a file.
Local only (not synced): a photo is a cache, not library data.
"""

from __future__ import annotations

import hashlib
import io
import threading
import time
from pathlib import Path

from sqlalchemy import select

from ..context import App
from ..db.models import Track
from ..metadata.http import ApiClient
from .dedup import name_key

NET_PX = 250
USER_PX = 500
NONE_TTL_S = 30 * 86_400  # «not found» is asked again after 30 days
DEEZER = "https://api.deezer.com"
_locks: dict[str, threading.Lock] = {}
_guard = threading.Lock()


def key_of(name: str) -> str:
    return name_key(name) or hashlib.sha1(name.encode()).hexdigest()[:16]


def _dir(app: App) -> Path:
    d = app.cfg.data_dir / "artists"
    d.mkdir(parents=True, exist_ok=True)
    return d


def paths(app: App, key: str) -> tuple[Path, Path, Path]:
    d = _dir(app)
    return d / f"{key}.user.webp", d / f"{key}.webp", d / f"{key}.none"


def existing(app: App, name: str) -> Path | None:
    user, net, _ = paths(app, key_of(name))
    return user if user.exists() else net if net.exists() else None


def known(app: App, user_only: bool = False) -> list[str]:
    """Keys that have a photo on disk (the UI asks only for these while network photos are off)."""
    out = set()
    for p in _dir(app).glob("*.user.webp" if user_only else "*.webp"):
        out.add(p.name.removesuffix(".webp").removesuffix(".user"))
    return sorted(out)


def encode(data: bytes, px: int) -> bytes:
    """Centre square, at most px, WebP q80; re-encoding drops EXIF and anything else in the file."""
    from PIL import Image, ImageOps

    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img)
    side = min(img.size)
    left, top = (img.width - side) // 2, (img.height - side) // 2
    img = img.crop((left, top, left + side, top + side)).convert("RGB")
    if side > px:
        img = img.resize((px, px), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "WEBP", quality=80)
    return buf.getvalue()


def is_placeholder(data: bytes) -> bool:
    """Deezer's grey silhouette («no photo») comes under a real image id: grey and only a few tones."""
    from PIL import Image

    img = Image.open(io.BytesIO(data)).convert("RGB").resize((64, 64))
    px = list(img.getdata())
    grey = all(max(r, g, b) - min(r, g, b) <= 10 for r, g, b in px)
    tones = len({(r // 16, g // 16, b // 16) for r, g, b in px})
    return grey and tones <= 12


def save_user(app: App, name: str, data: bytes) -> Path:
    user, _, none = paths(app, key_of(name))
    user.write_bytes(encode(data, USER_PX))
    none.unlink(missing_ok=True)
    return user


def reset_user(app: App, name: str) -> None:
    paths(app, key_of(name))[0].unlink(missing_ok=True)


def _deezer_artist(app: App, api: ApiClient, name: str) -> dict | None:
    """The Deezer artist behind this name: via our own matched tracks first (exact), then by name search."""
    key = name_key(name)
    with app.db.session() as s:
        ids = [d for d, arts in s.execute(select(Track.deezer_id, Track.artists_json).where(
            Track.deezer_id.is_not(None), Track.deleted.is_(False)).limit(5000))
            if arts and name_key(arts[0]) == key][:3]
    for tid in ids:
        a = (api.get_json(f"{DEEZER}/track/{tid}") or {}).get("artist") or {}
        if a.get("id") and name_key(a.get("name", "")) == key:
            return api.get_json(f"{DEEZER}/artist/{a['id']}") or a
    res = (api.get_json(f"{DEEZER}/search/artist", {"q": name, "limit": 10}) or {}).get("data") or []
    same = [a for a in res if name_key(a.get("name", "")) == key]
    return max(same, key=lambda a: a.get("nb_fan") or 0) if same else None


def _genius_picture(app: App, api: ApiClient, name: str) -> str:
    """Deezer has no photo of them (SoundCloud-only artists, owner 2026-12-21): Genius may have one."""
    from ..api.artists import library_titles
    from ..metadata.genius import Genius

    try:
        return (Genius(api).artist(name, library_titles(app, name)) or {}).get("image") or ""
    except Exception:
        return ""


def get_or_fetch(app: App, name: str) -> Path | None:
    """The photo to show, fetching it from Deezer once when allowed (setting on, not «none» lately)."""
    if (p := existing(app, name)) is not None or not app.cfg.artist_photos:
        return p
    key = key_of(name)
    with _guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:  # a grid of cards asks for the same artist at once
        if (p := existing(app, name)) is not None:
            return p
        _, net, none = paths(app, key)
        if none.exists() and time.time() - none.stat().st_mtime < NONE_TTL_S:
            return None
        api = ApiClient(app.db, app.cfg.user_agent)
        a = _deezer_artist(app, api, name)
        url = (a or {}).get("picture_medium") or ""
        if not url or "/artist//" in url:  # no such artist / Deezer's placeholder picture
            url = _genius_picture(app, api, name)
        if not url:
            none.touch()
            return None
        data = api.get_bytes(url)
        if not data:  # network trouble: not a «not found», try another time
            return None
        if is_placeholder(data) and "genius.com" not in url:
            none.touch()
            return None
        try:
            net.write_bytes(encode(data, NET_PX))
        except Exception:
            none.touch()
            return None
        none.unlink(missing_ok=True)
        return net
