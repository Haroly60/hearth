"""How alike two tracks sound (2026-12-08). «Поток» knew artists only: the quiet and the hard songs of one artist were the
same to it. From a minute of each file: the timbre (MFCC without the loudness) as its mean and spread, in numpy — no
model to download. Used for the step from the track before and for a wave «by» a track; «like everything that went well
in the session» was tried and did not predict what gets finished (`hearth eval flow`).

Local (reports/sound.json, by file hash; nothing syncs, nothing is sent) and lazy: measured in the background while
«Поток» is in use. A track that is not measured yet is neutral: neither better nor worse."""

from __future__ import annotations

import json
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
    mag = np.abs(np.fft.rfft(frames, axis=1))
    power = mag**2
    c = np.log(power @ _MEL.T + 1e-3) @ _DCT.T
    return [round(float(v), 3) for v in np.concatenate([c.mean(0), c.std(0)])] + _mood(x / rms, mag, power)


TIMBRE = 2 * (COEFS - 1)  # numbers of the timbre; the four of the mood stand after them
MOOD = ("moves", "hits", "swings", "noise")
_F = np.fft.rfftfreq(WIN, 1 / SR)
_NOTE = np.where((_F > 110) & (_F < 1800), np.round(12 * np.log2(np.maximum(_F, 1) / 440) + 69).astype(int) % 12, -1)


def _mood(x: np.ndarray, mag: np.ndarray, power: np.ndarray) -> list[float]:
    """How much the melody moves (hardly in hard, monotonous rap; a lot in a sung song), how much is struck, how far the loud parts are from
    the quiet ones, how noisy it is. 2026-12-25, a wave by a dekma track: his songs, Dmtboy, sHtriHCOD, ROKERVEKA★ are at 0.0–0.2 of the
    library by the first one, everybody the owner did not want there (Lxner, suziksss, drowsyy, MAIIKI, Takizava) at 0.5–0.9. Tempo, bass and
    mode were tried as well: they tell nothing."""
    chroma = np.stack([power[:, n == _NOTE].sum(1) for n in range(12)], 1)
    chroma /= chroma.sum(1, keepdims=True) + 1e-9
    parts = chroma[: len(chroma) // 10 * 10].reshape(-1, 10, 12).mean(1)  # half a second each
    moves = np.abs(np.diff(parts, axis=0)).sum(1).mean() if len(parts) > 1 else 0.0
    hits = np.maximum(0, np.diff(np.log1p(mag), axis=0)).mean()
    loud = np.sqrt((x[: len(x) // 1024 * 1024].reshape(-1, 1024) ** 2).mean(1))
    swings = np.log(np.percentile(loud, 95) / (np.percentile(loud, 20) + 1e-3))
    noise = np.exp(np.log(power + 1e-6).mean(1)).mean() / power.mean()
    return [round(float(moves), 4), round(float(hits), 4), round(float(swings), 3), float(f"{noise:.3g}")]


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
        old = load(app)
        got = {h: v for h, v in old.items() if h in here}
        # the cached finds first: there are few, and they are what «Поток» knows least about
        todo = list({r.sha256_audio: r for r in sorted(rows, key=lambda r: not r.preview) if r.sha256_audio not in got or got[r.sha256_audio] and len(got[r.sha256_audio]) == TIMBRE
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


# What makes the songs of ONE artist differ (the mix, the beat, the key) says nothing about whose scene they are: `kin` turns the
# numbers so that such differences weigh the same in every direction. 2026-12-24, a wave by dekma: Lxner, zeekayo, viceset were at
# 0.45–0.6 and dmtboy at 0.55 before; 0.08–0.10 and 0.34 after. A library of a few artists cannot teach it: what a thousand songs taught
# comes with Hearth (sound_prior.json: means, spreads and the matrix — no names), and gives way to the library's own as it grows.
ANY = 0.27  # the spread of the places of any songs
PRIOR_N, PRIOR_WITHIN = 100, 150  # weighs as so many songs / as so many differences between songs of one artist
_PRIOR = json.loads((Path(__file__).parent / "sound_prior.json").read_text(encoding="utf-8"))


def differences(x: np.ndarray, groups: list[list[int]]) -> tuple[np.ndarray, int]:
    """Sum of the products of the differences inside the groups, and how many there are."""
    d = [x[g] - x[g].mean(0) for g in groups if len(g) >= 3]
    return (sum(q.T @ q for q in d), sum(len(q) - 1 for q in d)) if d else (np.zeros((x.shape[1],) * 2), 0)


def _unit(x: np.ndarray) -> np.ndarray:
    return x / (np.linalg.norm(x, axis=1, keepdims=True) + 1e-6)


def _kin(v: np.ndarray, groups: list[list[int]]) -> np.ndarray:
    n = len(v)
    mean = (v.sum(0) + PRIOR_N * np.array(_PRIOR["mean"])) / (n + PRIOR_N)
    std = np.sqrt((((v - mean) ** 2).sum(0) + PRIOR_N * np.array(_PRIOR["std"]) ** 2) / (n + PRIOR_N))
    x = np.clip((v - mean) / (std + 1e-6), -4, 4)
    d, k = differences(x, groups)
    w = (d + PRIOR_WITHIN * np.array(_PRIOR["within"])) / (k + PRIOR_WITHIN)
    w = 0.7 * w + 0.3 * np.trace(w) / len(w) * np.eye(len(w))  # some hundred songs do not know 39 × 39 numbers
    val, vec = np.linalg.eigh(w)
    y = x @ (vec / np.sqrt(val))
    return _unit(y - y.sum(0) / (n + PRIOR_N)).astype(np.float32)


class Sound:
    """The likeness of two tracks: `pair` as they are heard one after another, on the scale of this library; `mean` / `to` as the
    scene they belong to (`_kin`)."""

    def __init__(self, app: App, tracks: dict) -> None:
        got = load(app)
        rows = [(r.id, got[r.sha256_audio]) for r in _rows(app) if got.get(r.sha256_audio)]
        self.row = {tid: i for i, (tid, _) in enumerate(rows)}
        self.x = None
        if not rows:
            return
        v = np.array([x[:TIMBRE] for _, x in rows], np.float32)
        # places among the songs that came with Hearth, 0 … 1; NaN: measured before there was a mood, it will be measured again
        m = np.array([x[TIMBRE:] or [np.nan] * len(MOOD) for _, x in rows], np.float32)
        self.mood = np.stack([np.interp(m[:, k], q, np.linspace(0, 1, len(q))) for k, q in enumerate(_PRIOR["mood"])], 1)
        by: dict[str, list[int]] = {}
        for tid, i in self.row.items():
            if (t := tracks.get(tid)) and t.artists:
                by.setdefault(t.artists[0], []).append(i)
        self.kin = _kin(v, list(by.values()))
        if len(rows) >= 30:  # fewer: nothing to compare on
            self.x = _unit(np.clip((v - v.mean(0)) / (v.std(0) + 1e-6), -4, 4))

    def mean(self, ids: list[str], more: list[str] = ()) -> np.ndarray | None:
        """How they sound on the whole; `more` weighs as much as all of `ids`."""
        parts = [self.kin[r].mean(0) for g in (ids, more) if (r := [self.row[i] for i in g if i in self.row])]
        if not parts:
            return None
        m = sum(parts)
        return m / (np.linalg.norm(m) + 1e-6)

    def even(self, ids: list[str], more: list[str] = ()) -> tuple[np.ndarray, np.ndarray] | None:
        """The mood of these songs (`more`, the very song or album the wave is by, weighs as much as all of them) and how strictly each side of
        it is to be kept: not at all where the songs themselves differ as any songs do (Платина), strictly where they are all alike (dekma)."""
        def rows(g):
            r = self.mood[[self.row[i] for i in g if i in self.row]] if self.x is not None else np.zeros((0, len(MOOD)))
            return r[~np.isnan(r).any(1)]
        a, b = rows(ids), rows(more)
        if not len(a) and not len(b):
            return None
        parts = [x.mean(0) for x in (a, b) if len(x)]
        n, q = len(a), 4  # a few songs do not show how even somebody is: as if four more had any mood
        spread = np.sqrt(((((a - a.mean(0)) ** 2).sum(0) if n else 0) + q * ANY**2) / (n + q))
        return sum(parts) / len(parts), np.clip((ANY / spread) ** 2 - 1, 0, 6) * (n / (n + 1))

    def clash(self, even: tuple | None, b: str) -> float:
        """0: the mood of this song goes with `even`; 0.3 and more: it does not."""
        j = self.row.get(b)
        if even is None or j is None or np.isnan(self.mood[j]).any():
            return 0.0
        return 0.7 * float((np.maximum(0, np.abs(self.mood[j] - even[0]) - 0.1) * even[1]).mean())

    def to(self, ref: np.ndarray | None, b: str) -> float:
        j = self.row.get(b)
        return 0.0 if ref is None or j is None else float(self.kin[j] @ ref)

    def pair(self, a: str | None, b: str) -> float:
        """−1 … 1; 0 when one is not measured."""
        i, j = self.row.get(a or ""), self.row.get(b)
        return 0.0 if i is None or j is None or self.x is None else float(self.x[i] @ self.x[j])
