"""«Спокойное» / «Энергичное» (owner 2026-12-07): how energetic a track sounds, measured from its audio. Genres do not
help (most of a library is one genre) and no catalog gives it. Three numbers per file from a minute of the track: how
loud it is mastered, how much happens in it (spectral flux), how bright it is. It is energy, not emotion: a sad song
played hard is «energetic». A track is placed by its rank inside THIS library, so both moods exist in any library.

Local (reports/energy.json, by file hash; nothing syncs) and lazy: measured when a mood wave is first asked for, in
random order, so the first portion needs only a sample; the rest follows in the background."""

from __future__ import annotations

import logging
import random
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from sqlalchemy import select

from ..context import App
from ..db.models import File, Track
from ..library.probe import ffmpeg_bin
from ..textio import read_json, write_json

log = logging.getLogger("hearth.recs")
VERSION = 1
MOODS = ("calm", "energetic")
SHARE = 0.35  # of the library on each side; the middle belongs to neither
WEIGHTS = (0.35, 0.40, 0.25)  # loudness, flux, brightness
SAMPLE = 80  # measured tracks enough to rank the others
WAIT_S = 15.0
SR, WIN, HOP = 11025, 1024, 256
_lock = threading.Lock()  # one measuring at a time
_io = threading.Lock()
_measured = 0  # by the analysis that runs now
#: [measured, enough to start] while a wave waits for it (the player shows it), else None
waiting: list[int] | None = None


def _path(app: App) -> Path:
    return app.cfg.data_dir / "reports" / "energy.json"


def load(app: App) -> dict[str, list[float] | None]:
    """file hash -> [loudness dB, flux, brightness Hz]; None = the file could not be decoded."""
    with _io:
        try:
            d = read_json(_path(app))
            return d["files"] if d.get("v") == VERSION else {}
        except (OSError, ValueError, KeyError, AttributeError):
            return {}


def measure(path: Path, duration_s: float) -> list[float] | None:
    start = max(0.0, duration_s * 0.35 - 5) if duration_s > 70 else 0.0  # past the intro
    r = subprocess.run([ffmpeg_bin(), "-v", "error", "-nostdin", "-threads", "1", "-ss", f"{start:.1f}", "-t", "60",
                        "-i", str(path), "-map", "0:a:0", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                       capture_output=True, timeout=60)
    x = np.frombuffer(r.stdout[: len(r.stdout) // 4 * 4], np.float32)
    if len(x) < WIN * 4:
        return None
    rms = float(np.sqrt(np.mean(x * x)))
    if not np.isfinite(rms) or rms < 1e-5:
        return None
    frames = np.lib.stride_tricks.sliding_window_view(x / rms, WIN)[::HOP] * np.hanning(WIN).astype(np.float32)
    mag = np.abs(np.fft.rfft(frames, axis=1)).astype(np.float32)
    power = mag**2
    flux = np.maximum(0, np.diff(np.log1p(mag), axis=0)).mean()
    bright = (power.sum(0) * np.fft.rfftfreq(WIN, 1 / SR)).sum() / power.sum()
    return [round(20 * float(np.log10(rms)), 2), round(float(flux), 5), round(float(bright), 1)]


def _rows(app: App) -> list:
    with app.db.session() as s:
        return s.execute(select(Track.id, Track.preview, Track.duration_ms, File.sha256_audio, File.path_rel)
                         .join(File, File.sha256_audio == Track.file_hash)
                         .where(Track.user_id == app.user_id, Track.deleted.is_(False))).all()


def analyze(app: App, workers: int = 3) -> int:
    """Measures what is not measured yet. A file that is not on this device is left for later."""
    global _measured
    if not _lock.acquire(blocking=False):
        return 0
    _measured = 0
    try:
        got = load(app)
        rows = _rows(app)
        todo = list({r.sha256_audio: r for r in rows if r.sha256_audio not in got
                     and (app.cfg.lib_root / r.path_rel).exists()}.values())
        if not todo:
            return 0
        random.shuffle(todo)
        got = {h: v for h, v in got.items() if h in {r.sha256_audio for r in rows}}

        def one(r):
            try:
                return r.sha256_audio, measure(app.cfg.lib_root / r.path_rel, r.duration_ms / 1000)
            except (OSError, subprocess.SubprocessError, ValueError) as e:
                log.warning("energy of %s: %r", r.path_rel, e)
                return r.sha256_audio, None

        with ThreadPoolExecutor(workers) as pool:
            for k, (h, v) in enumerate(pool.map(one, todo), 1):
                got[h] = v
                _measured = k
                if k % 40 == 0 or k == len(todo):
                    with _io:
                        write_json(_path(app), {"v": VERSION, "files": got})
        return len(todo)
    finally:
        _lock.release()


def prepare(app: App) -> None:
    """Measure in the background; wait only while there is too little to rank by."""
    rows = [r for r in _rows(app) if not r.preview]
    t = threading.Thread(target=analyze, args=(app,), name="energy", daemon=True)
    t.start()
    global waiting
    end = time.monotonic() + WAIT_S
    enough = min(SAMPLE, len(rows))
    try:
        while time.monotonic() < end:
            got = load(app)
            have = sum(r.sha256_audio in got for r in rows)
            if have >= SAMPLE or not (t.is_alive() or _lock.locked()):
                return
            waiting = [min(enough, max(have, _measured)), enough]
            time.sleep(0.2)
    finally:
        waiting = None


def levels(app: App) -> dict[str, float]:
    """track id -> 0 (the calmest of the library) … 1 (the most energetic). Cached finds are placed on the
    library's scale."""
    got = load(app)
    rows = [(r.id, r.preview, got[r.sha256_audio]) for r in _rows(app) if got.get(r.sha256_audio)]
    own = np.array([v for _, p, v in rows if not p])
    if not len(own):
        return {}
    every = np.array([v for _, _, v in rows])

    def rank(ref: np.ndarray, x: np.ndarray) -> np.ndarray:
        ref = np.sort(ref)
        return (np.searchsorted(ref, x, "left") + np.searchsorted(ref, x, "right")) / (2 * len(ref))

    def mix(m: np.ndarray) -> np.ndarray:
        return sum(w * rank(own[:, k], m[:, k]) for k, w in enumerate(WEIGHTS))

    return dict(zip([r[0] for r in rows], rank(mix(own), mix(every)).tolist(), strict=True))


def fitting(app: App, mood: str) -> set[str]:
    lv = levels(app)
    return {t for t, v in lv.items() if (v <= SHARE if mood == "calm" else v >= 1 - SHARE)}
