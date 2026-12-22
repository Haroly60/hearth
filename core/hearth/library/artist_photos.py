"""Artist photos (task 4.1): optional, on demand, cached on disk; a photo the user uploads always wins.

Files in <data>/artists/: <key>.user.webp (uploaded), <key>.webp (Deezer), <key>.none (looked up, nothing —
its mtime is when). key = dedup.name_key, so spellings of one artist share a photo. Everything is re-encoded
(square crop, ≤250 px from the network / ≤500 px uploaded, WebP q80): no EXIF, ~15–30 KB a file.
Local only (not synced): a photo is a cache, not library data.
"""

from __future__ import annotations

import hashlib
import io
import logging
import queue
import re
import threading
import time
from pathlib import Path

from sqlalchemy import select

from ..context import App
from ..db.models import Track
from ..metadata.http import ApiClient
from .dedup import name_key

NET_PX = 400  # the artist page shows it at 176 px, twice that on a HiDPI screen
USER_PX = 500
NONE_TTL_S = 30 * 86_400  # «not found» is asked again after 30 days
REFRESH_S = 30 * 86_400  # a found photo is asked again after 30 days (owner 2026-12-21); the old one shows meanwhile
# «nothing on Genius» marked before this did not see names like «Пошлая Молли (Poshlaya Molly)»: asked again
GENIUS_NONE_SINCE = 1797897600  # 2026-12-22 00:00 UTC
DEEZER = "https://api.deezer.com"
WAIT_S = 6.0  # a photo nobody has yet: how long a request waits for the background before the cover is shown
log = logging.getLogger(__name__)
_guard = threading.Lock()
_pending: dict[str, threading.Event] = {}
_queue: queue.Queue = queue.Queue()
_worker: threading.Thread | None = None


def key_of(name: str) -> str:
    return name_key(name) or hashlib.sha1(name.encode()).hexdigest()[:16]


def _dir(app: App) -> Path:
    d = app.cfg.data_dir / "artists"
    d.mkdir(parents=True, exist_ok=True)
    return d


def paths(app: App, key: str) -> tuple[Path, Path, Path]:
    d = _dir(app)
    return d / f"{key}.user.webp", d / f"{key}.webp", d / f"{key}.none"


def _source_paths(app: App, key: str, source: str) -> tuple[Path, Path]:
    """(photo, «nothing there» mark) of one source: Deezer keeps the old names, Genius has its own (owner
    2026-12-21: switching the source must not throw the other one's photos away)."""
    d = _dir(app)
    return (d / f"{key}.webp", d / f"{key}.none") if source == "deezer" else (d / f"{key}.{source}.webp", d / f"{key}.{source}.none")


def _order(app: App) -> tuple[str, str]:
    return ("genius", "deezer") if app.cfg.artist_photo_source == "genius" else ("deezer", "genius")


def existing(app: App, name: str) -> Path | None:
    key = key_of(name)
    user = paths(app, key)[0]
    if user.exists():
        return user
    for src in _order(app):
        if (p := _source_paths(app, key, src)[0]).exists():
            return p
    return None


def known(app: App, user_only: bool = False) -> list[str]:
    """Keys that have a photo on disk (the UI asks only for these while network photos are off)."""
    out = set()
    for p in _dir(app).glob("*.user.webp" if user_only else "*.webp"):
        out.add(p.name.removesuffix(".webp").removesuffix(".user").removesuffix(".genius"))
    return sorted(out)


def versions(app: App) -> dict[str, int]:
    """{key: mtime in ms of the photo that is shown} — the UI puts it in the address, so a picture is cached by the
    window for good and asked again only when that very photo changed (owner 2026-12-22: before, one new photo
    anywhere changed every address and every avatar loaded again)."""
    out: dict[str, int] = {}
    for key in known(app):
        user = paths(app, key)[0]
        p = user if user.exists() else next((q for src in _order(app) if (q := _source_paths(app, key, src)[0]).exists()), None)
        if p is not None:
            try:
                out[key] = int(p.stat().st_mtime * 1000)
            except OSError:
                pass
    return out


# --- the header picture behind the artist's name (Genius): kept here once, not loaded from the site each visit
HEADER_PX = 1600
HEADER_HOSTS = ("images.genius.com", "images.rapgenius.com", "assets.genius.com", "t2.genius.com")


def header_ok(url: str) -> bool:
    from urllib.parse import urlparse

    u = urlparse(url)
    return u.scheme == "https" and (u.hostname or "") in HEADER_HOSTS


def header_path(app: App, url: str) -> Path:
    d = _dir(app) / "headers"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{hashlib.sha1(url.encode()).hexdigest()[:20]}.webp"


def header_get(app: App, url: str, timeout: float = 10) -> Path | None:
    """The picture on disk (fetched and shrunk to ≤1600 px wide the first time)."""
    if not header_ok(url):
        return None
    p = header_path(app, url)
    if p.exists():
        return p
    from PIL import Image

    data = ApiClient(app.db, app.cfg.user_agent).get_bytes(url, timeout=timeout)
    if not data:
        return None
    try:
        img = Image.open(io.BytesIO(data)).convert("RGB")
        if img.width > HEADER_PX:
            img = img.resize((HEADER_PX, round(img.height * HEADER_PX / img.width)), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, "WEBP", quality=82)
    except Exception:
        return None
    tmp = p.with_name(p.name + ".part")
    tmp.write_bytes(buf.getvalue())
    tmp.replace(p)
    return p


def header_soon(app: App, url: str | None) -> None:
    """Fetch it in the background (the description was asked: the picture is wanted next)."""
    if url and header_ok(url) and not header_path(app, url).exists():
        threading.Thread(target=lambda: _quiet(header_get, app, url), name="artist-header", daemon=True).start()


def _quiet(fn, *a) -> None:
    try:
        fn(*a)
    except Exception as e:
        log.info("artist header: %r", e)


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


def is_genius_placeholder(data: bytes) -> bool:
    """Genius's «no picture» (a pale grey square with a darker face, default_cover_image.png), also after our own
    re-encoding. Narrow on purpose: black-and-white photos are common there, so the greys and the plain corners of
    that very picture are asked for."""
    from PIL import Image

    img = Image.open(io.BytesIO(data)).convert("RGB").resize((32, 32))
    px = list(img.getdata())
    if any(max(p) - min(p) > 8 for p in px):
        return False
    grey = [p[0] for p in px]
    back = grey[0]
    flat = sum(abs(g - back) <= 4 for g in grey) / len(grey)
    return 140 <= back <= 165 and all(abs(grey[i] - back) <= 4 for i in (31, -32, -1)) and flat > 0.75 and min(grey) > 90


def drop_genius_placeholders(app: App) -> int:
    """Grey pictures saved as photos before 2026-12-22: removed, so Deezer's photo (or the cover) shows as before."""
    n = 0
    for p in _dir(app).glob("*.genius.webp"):
        try:
            if p.stat().st_size > 4096 or not is_genius_placeholder(p.read_bytes()):  # a flat square is ~1 KB
                continue
            p.unlink()
            p.with_name(p.name.removesuffix(".webp") + ".none").touch()
            n += 1
        except OSError:
            continue
        except Exception:  # not a picture: not this function's business
            continue
    if n:
        log.info("artist photos: %d Genius placeholders removed", n)
    return n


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
    from ..api.artists import library_titles
    from ..metadata.genius import for_app as genius_for

    return (genius_for(app, api).artist(name, library_titles(app, name)) or {}).get("image") or ""


def _fetch(app: App, api: ApiClient, name: str, src: str) -> Path | None:
    """One source's photo onto the disk; a sure «nothing there» is marked for NONE_TTL_S, network trouble is not."""
    from ..metadata import genius

    photo, none = _source_paths(app, key_of(name), src)
    if _none_fresh(none):
        return None
    if src == "genius" and genius.status() is not None:  # cut off a moment ago: not now
        return None
    try:
        if src == "genius":
            url = _genius_picture(app, api, name)
        else:
            url = ((_deezer_artist(app, api, name) or {}).get("picture_medium")) or ""
            if "/artist//" in url:  # Deezer's placeholder picture
                url = ""
    except Exception:  # no answer: another time
        return None
    if not url:
        none.touch()
        return None
    data = api.get_bytes(url, timeout=10)
    if not data:  # network trouble: not a «not found», try another time
        return None
    try:
        if is_placeholder(data) if src == "deezer" else is_genius_placeholder(data):
            none.touch()
            return None
        photo.write_bytes(encode(data, NET_PX))
    except Exception:
        none.touch()
        return None
    none.unlink(missing_ok=True)
    return photo


def _none_fresh(none: Path) -> bool:
    if not none.exists():
        return False
    t = none.stat().st_mtime
    return time.time() - t < NONE_TTL_S and not (none.name.endswith(".genius.none") and t < GENIUS_NONE_SINCE)


def _needed(app: App, key: str) -> bool:
    """Is a source worth asking: one before the first photo on disk that has no fresh «nothing there» mark."""
    from ..metadata import genius

    for src in _order(app):
        photo, none = _source_paths(app, key, src)
        if _none_fresh(none):
            if photo.exists():
                return False
            continue
        if photo.exists() and time.time() - photo.stat().st_mtime < REFRESH_S:
            return False
        if src == "genius" and genius.status() is not None:  # cut off: not now (Deezer's may still come)
            if photo.exists():  # an old one: it stays until Genius answers again
                return False
            continue
        return True
    return False


def _fetch_all(app: App, name: str) -> None:
    key = key_of(name)
    api = ApiClient(app.db, app.cfg.user_agent)
    for src in _order(app):
        photo = _source_paths(app, key, src)[0]
        if photo.exists() and time.time() - photo.stat().st_mtime < REFRESH_S:
            return
        stale = photo.exists()
        if _fetch(app, api, name, src) is not None or stale:  # a month old and nothing new: the old one stays
            return


def _work() -> None:
    while True:
        app, name, key = _queue.get()
        try:
            _fetch_all(app, name)
        except Exception as e:  # one artist's trouble is not the queue's
            log.warning("artist photo %s: %r", name, e)
        finally:
            with _guard:
                ev = _pending.pop(key, None)
            if ev:
                ev.set()


def _schedule(app: App, name: str) -> threading.Event | None:
    """Ask for the photo in the background, one artist at a time (owner 2026-12-21, Windows: a grid of photos
    waiting on Genius held every request of the page for minutes)."""
    global _worker
    key = key_of(name)
    with _guard:
        if key in _pending:
            return _pending[key]
        if not _needed(app, key):
            return None
        ev = _pending[key] = threading.Event()
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_work, name="artist-photos", daemon=True)
            _worker.start()
    _queue.put((app, name, key))
    return ev


def pending() -> int:
    with _guard:
        return len(_pending)


def wait_idle(timeout: float = 10.0) -> bool:
    end = time.monotonic() + timeout
    while pending() and time.monotonic() < end:
        time.sleep(0.02)
    return not pending()


def get_or_fetch(app: App, name: str, wait: float = WAIT_S) -> Path | None:
    """The photo to show: the user's own, else the chosen source's (Genius by default — the artist's own picture,
    often where Deezer has none), else the other one's. Never waits on the network for a photo it can show: the
    missing one is asked in the background; with none at all it waits up to `wait` seconds, then answers 404 (the
    page shows the cover and asks again when `have` grows)."""
    key = key_of(name)
    if paths(app, key)[0].exists() or not app.cfg.artist_photos:
        return existing(app, name)
    ev = _schedule(app, name)
    have = existing(app, name)
    if have is not None or ev is None:
        return have
    ev.wait(wait)
    return existing(app, name)


# --- between the owner's devices (owner 2026-12-21: Genius refuses the Windows PC, the laptop has it all) ---
_SYNC_NAME = re.compile(r"^[^/\\:*?\"<>|\x00-\x1f]{1,160}\.webp$")
SYNC_MAX = 2 * 1024 * 1024


def sync_name_ok(fname: str) -> bool:
    """Network photos only (Deezer's and Genius's): the user's own stays on the device they were set on."""
    return bool(_SYNC_NAME.match(fname)) and ".." not in fname and not fname.endswith(".user.webp")


def sync_index(app: App) -> dict[str, int]:
    """{file name: mtime in ms} of the network photos here."""
    return {p.name: int(p.stat().st_mtime * 1000) for p in _dir(app).glob("*.webp") if sync_name_ok(p.name)}


def sync_read(app: App, fname: str) -> bytes | None:
    p = _dir(app) / fname
    return p.read_bytes() if sync_name_ok(fname) and p.is_file() else None


def sync_write(app: App, fname: str, data: bytes, mtime_ms: int) -> bool:
    """A photo from another device: kept only if it is a picture; its age comes along (the monthly refresh counts it)."""
    import os

    if not sync_name_ok(fname) or not data or len(data) > SYNC_MAX:
        return False
    from PIL import Image

    try:  # decoded whole: a cut or broken file must not replace a photo that shows (owner 2026-12-22)
        img = Image.open(io.BytesIO(data))
        img.load()
        if min(img.size) < 16 or (fname.endswith(".genius.webp") and is_genius_placeholder(data)):
            return False
    except Exception:
        return False
    p = _dir(app) / fname
    tmp = p.with_name(p.name + ".part")
    tmp.write_bytes(data)
    tmp.replace(p)
    t = min(mtime_ms / 1000, time.time())
    os.utime(p, (t, t))
    p.with_name(p.name.removesuffix(".webp") + ".none").unlink(missing_ok=True)  # it is there after all
    return True


def forget_genius_none(app: App) -> int:
    """«Nothing on Genius» marks: wrong when Genius only refused (before 2026-12-21 a 403 looked like «not found»)."""
    n = 0
    for p in _dir(app).glob("*.genius.none"):
        p.unlink(missing_ok=True)
        n += 1
    return n
