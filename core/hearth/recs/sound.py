"""How alike two tracks sound (2026-12-08). «Поток» knew artists only: the quiet and the hard songs of one artist were the
same to it. From a minute of each file: the timbre (MFCC without the loudness) as its mean and spread, in numpy — no
model to download. Used for the step from the track before and for a wave «by» a track; «like everything that went well
in the session» was tried and did not predict what gets finished (`hearth eval flow`).

Local (reports/sound.json, by file hash; nothing syncs, nothing is sent) and lazy: measured in the background while
«Поток» is in use. A track that is not measured yet is neutral: neither better nor worse."""

from __future__ import annotations

import logging
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from ..context import App
from ..library.probe import ffmpeg_bin
from ..memory import give_back
from ..textio import read_json, write_json
from .mood import _rows

log = logging.getLogger("hearth.recs")
VERSION = 1
SR, WIN, HOP, MELS, COEFS = 22050, 2048, 1024, 40, 20
_lock = threading.Lock()  # one measuring at a time
_io = threading.Lock()
_mem: dict = {"key": None, "files": {}}


def _mel() -> np.ndarray:
    f = np.fft.rfftfreq(WIN, 1 / SR)
    p = 700 * (10 ** (np.linspace(2595 * np.log10(1 + 30 / 700), 2595 * np.log10(1 + 11000 / 700), MELS + 2) / 2595) - 1)
    return np.array([np.clip(np.minimum((f - a) / (b - a), (c - f) / (c - b)), 0, None)
                     for a, b, c in zip(p, p[1:], p[2:], strict=False)], np.float32)


_MEL = _mel()
_DCT = np.cos(np.pi / MELS * (np.arange(MELS) + 0.5)[None] * np.arange(1, COEFS)[:, None]).astype(np.float32)


def measure(path: Path, duration_s: float) -> list[float] | None:
    start = max(0.0, duration_s * 0.35 - 5) if duration_s > 70 else 0.0  # past the intro
    r = subprocess.run([ffmpeg_bin(), "-v", "error", "-nostdin", "-threads", "1", "-ss", f"{start:.1f}", "-t", "60",
                        "-i", str(path), "-map", "0:a:0", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                       capture_output=True, timeout=60)
    x = np.frombuffer(r.stdout[: len(r.stdout) // 4 * 4], np.float32)
    if len(x) < WIN * 8:
        return None
    rms = float(np.sqrt(np.mean(x * x)))
    if not np.isfinite(rms) or rms < 1e-5:
        return None
    frames = np.lib.stride_tricks.sliding_window_view(x / rms, WIN)[::HOP] * np.hanning(WIN).astype(np.float32)
    c = np.log((np.abs(np.fft.rfft(frames, axis=1)) ** 2) @ _MEL.T + 1e-3) @ _DCT.T
    return [round(float(v), 3) for v in np.concatenate([c.mean(0), c.std(0)])]


def _path(app: App) -> Path:
    return app.cfg.data_dir / "reports" / "sound.json"


def load(app: App) -> dict[str, list[float] | None]:
    """file hash -> numbers; None = the file could not be decoded."""
    p = _path(app)
    with _io:
        try:
            key = (str(p), p.stat().st_mtime_ns)
            if _mem["key"] != key:
                d = read_json(p)
                _mem.update(key=key, files=d["files"] if d.get("v") == VERSION else {})
            return _mem["files"]
        except (OSError, ValueError, KeyError, AttributeError):
            return {}


def analyze(app: App, workers: int = 2) -> int:
    """Measures what is not measured yet. A file that is not on this device is left for later."""
    if not _lock.acquire(blocking=False):
        return 0
    try:
        rows = _rows(app)
        here = {r.sha256_audio for r in rows}
        got = {h: v for h, v in load(app).items() if h in here}
        # the cached finds first: there are few, and they are what «Поток» knows least about
        todo = list({r.sha256_audio: r for r in sorted(rows, key=lambda r: not r.preview) if r.sha256_audio not in got
                     and (app.cfg.lib_root / r.path_rel).exists()}.values())

        def one(r):
            try:
                return r.sha256_audio, measure(app.cfg.lib_root / r.path_rel, r.duration_ms / 1000)
            except (OSError, subprocess.SubprocessError, ValueError) as e:
                log.warning("sound of %s: %r", r.path_rel, e)
                return r.sha256_audio, None

        with ThreadPoolExecutor(workers) as pool:
            for k, (h, v) in enumerate(pool.map(one, todo), 1):
                got[h] = v
                if k % 60 == 0 or k == len(todo):
                    with _io:
                        _path(app).parent.mkdir(parents=True, exist_ok=True)
                        write_json(_path(app), {"v": VERSION, "files": got})
        if todo:
            give_back()
        return len(todo)
    finally:
        _lock.release()


class Sound:
    """The likeness of two tracks, on the scale of this library."""

    def __init__(self, app: App) -> None:
        got = load(app)
        rows = [(r.id, got[r.sha256_audio]) for r in _rows(app) if got.get(r.sha256_audio)]
        self.row = {tid: i for i, (tid, _) in enumerate(rows)}
        if len(rows) < 30:  # nothing to compare on
            self.row = {}
            return
        x = np.array([v for _, v in rows], np.float32)
        x = np.clip((x - x.mean(0)) / (x.std(0) + 1e-6), -4, 4)
        self.x = x / (np.linalg.norm(x, axis=1, keepdims=True) + 1e-6)

    def mean(self, ids: list[str], more: list[str] = ()) -> np.ndarray | None:
        """How they sound on the whole; `more` weighs as much as all of `ids`."""
        parts = [self.x[r].mean(0) for g in (ids, more) if (r := [self.row[i] for i in g if i in self.row])]
        if not parts:
            return None
        m = sum(parts)
        return m / (np.linalg.norm(m) + 1e-6)

    def to(self, ref: np.ndarray | None, b: str) -> float:
        j = self.row.get(b)
        return 0.0 if ref is None or j is None else float(self.x[j] @ ref)

    def pair(self, a: str | None, b: str) -> float:
        """−1 … 1; 0 when one is not measured."""
        i, j = self.row.get(a or ""), self.row.get(b)
        return 0.0 if i is None or j is None else float(self.x[i] @ self.x[j])
