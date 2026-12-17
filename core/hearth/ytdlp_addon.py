"""A newer yt-dlp for the packaged Core (YouTube breaks old versions within weeks; a release of the whole app
for each of them would be too slow).

<data>/addons/yt-dlp/<version>/yt_dlp — downloaded from PyPI (the wheel is pure Python), checked by importing it
in a child Core (`hearth-core ytdlp-check <dir>`), used from the next start. The newest good one wins over the
bundled sources; a broken download is never activated. Only in the packaged app: a git checkout gets yt-dlp
from `uv sync`."""

from __future__ import annotations

import io
import json
import logging
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

log = logging.getLogger("hearth.ytdlp")
PYPI = "https://pypi.org/pypi/yt-dlp/json"
KEEP = 2  # versions kept on disk: the active one and the one before


def frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def _data_dir() -> Path:
    from .config import _default_data_dir

    return _default_data_dir()


def addons_dir() -> Path:
    return _data_dir() / "addons" / "yt-dlp"


def _vkey(v: str) -> tuple:
    return tuple(int(x) if x.isdigit() else 0 for x in v.replace("-", ".").split("."))


def bundled_version() -> str | None:
    base = Path(getattr(sys, "_MEIPASS", "")) / "pylib" / "yt_dlp" / "version.py"
    try:
        for line in base.read_text(encoding="utf-8").splitlines():
            if line.startswith("__version__"):
                return line.split("=", 1)[1].strip().strip("'\"")
    except OSError:
        return None
    return None


def installed() -> list[str]:
    """Good (checked) versions on disk, newest first."""
    d = addons_dir()
    if not d.is_dir():
        return []
    out = [p.name for p in d.iterdir() if (p / "ok").exists() and (p / "yt_dlp").is_dir()]
    return sorted(out, key=_vkey, reverse=True)


def activate() -> None:
    """Before anything imports yt_dlp: the newest checked download first on sys.path, if newer than the bundled."""
    if not frozen():
        return
    have = installed()
    bundled = bundled_version() or "0"
    if have and _vkey(have[0]) > _vkey(bundled):
        sys.path.insert(0, str(addons_dir() / have[0]))


def update(client=None) -> str | None:
    """Download the newest yt-dlp if it is newer than what runs; returns the version installed, else None."""
    if not frozen():
        return None
    import httpx

    http = client or httpx.Client(timeout=30, follow_redirects=True)
    meta = http.get(PYPI).json()
    latest = meta["info"]["version"]
    current = max([bundled_version() or "0", *installed()], key=_vkey)
    if _vkey(latest) <= _vkey(current):
        return None
    wheel = next((f for f in meta["releases"].get(latest, []) if f["filename"].endswith("-py3-none-any.whl")), None)
    if wheel is None:
        return None
    data = http.get(wheel["url"]).content
    import hashlib

    if hashlib.sha256(data).hexdigest() != wheel["digests"]["sha256"]:
        raise ValueError("yt-dlp wheel: checksum mismatch")
    dest = addons_dir() / latest
    tmp = dest.with_name(latest + ".part")
    shutil.rmtree(tmp, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for n in z.namelist():
            if n.startswith("yt_dlp/"):
                z.extract(n, tmp)
    # import it in a separate Core process: a broken download must not break the next start
    r = subprocess.run([sys.executable, "ytdlp-check", str(tmp)], capture_output=True, text=True, timeout=120,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if r.returncode != 0 or latest not in r.stdout:
        shutil.rmtree(tmp, ignore_errors=True)
        raise RuntimeError(f"yt-dlp {latest} did not import: {(r.stderr or r.stdout)[-300:]}")
    (tmp / "ok").write_text(latest, encoding="utf-8")
    shutil.rmtree(dest, ignore_errors=True)
    os.replace(tmp, dest)
    for old in installed()[KEEP:]:
        shutil.rmtree(addons_dir() / old, ignore_errors=True)
    log.info("yt-dlp %s downloaded, used from the next start", latest)
    return latest


def check(path: str) -> int:
    """`hearth-core ytdlp-check <dir>`: import yt_dlp from there and print its version."""
    sys.path.insert(0, path)
    for k in [m for m in sys.modules if m == "yt_dlp" or m.startswith("yt_dlp.")]:
        del sys.modules[k]
    import yt_dlp  # noqa: F401
    from yt_dlp.version import __version__

    with yt_dlp.YoutubeDL({"quiet": True}) as y:  # the extractors load
        y.get_info_extractor("Youtube")
    print(json.dumps({"version": __version__}))
    return 0
