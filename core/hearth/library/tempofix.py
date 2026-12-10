"""Playing a sped-up upload whose pitch was kept (files.play_tempo, ingest/speedcheck.py) at the original tempo.

The player decodes whole files into buffers and has no pitch-keeping stretch, so Core serves a stretched copy:
ffmpeg atempo (WSOLA) into FLAC — lossless over the decoded audio, nothing lossy re-encoded, the library file
untouched. atempo, not rubberband (owner 2026-12-10, «Привычка» ×1.009): it brought the copy closer to the
store's preview (0.89 vs 0.80), is 6× faster (0.65 s for 3 min) and is in every ffmpeg build, Windows too.
A derived cache: up to KEEP files, the least recently played go first."""

from __future__ import annotations

import subprocess
import threading
from pathlib import Path

from .probe import ffmpeg_bin

KEEP = 12  # ~40 MB each
_locks: dict[str, threading.Lock] = {}
_guard = threading.Lock()


def cache_dir(data_cache: Path) -> Path:
    return data_cache / "tempo"


def stretched(data_cache: Path, src: Path, file_hash: str, tempo: float) -> Path:
    """The copy at the original tempo; made on first play (the player shows «загружается» meanwhile)."""
    d = cache_dir(data_cache)
    out = d / f"{file_hash[:24]}-{tempo:.4f}.flac"
    with _guard:
        lock = _locks.setdefault(out.name, threading.Lock())
    with lock:  # the player asks for the next track ahead: one ffmpeg per file
        if out.exists():
            out.touch()  # recently played: kept longest
            return out
        d.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".part.flac")
        subprocess.run([ffmpeg_bin(), "-v", "error", "-nostdin", "-y", "-i", str(src), "-map", "0:a:0",
                        "-af", f"atempo={tempo:.5f}", "-c:a", "flac", "-compression_level", "2", str(tmp)],
                       check=True, capture_output=True, timeout=180)
        tmp.replace(out)
        _trim(d)
        return out


def _trim(d: Path) -> None:
    files = sorted((p for p in d.glob("*.flac") if not p.name.endswith(".part.flac")),
                   key=lambda p: p.stat().st_mtime, reverse=True)
    for p in files[KEEP:]:
        p.unlink(missing_ok=True)
