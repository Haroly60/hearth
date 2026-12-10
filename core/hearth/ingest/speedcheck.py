"""Sped-up uploads (owner 2026-12-10, a friend's «короткий» complaints): re-uploaders speed a song up by 1–2 % to slip
past content matching. madk1d «последним летом» from a «madk1d» account was 121.4 s against 123 s — the same
recording ×1.016 with the pitch; a «Привычка» re-upload ×1.009 with the pitch kept. The length alone proves
nothing (stores round it to a second, uploads differ in silence), so it only gives the guess: the file is undone
by that ratio, both ways, and compared with the store's preview. A version is called sped up only when undoing it
makes it clearly MORE like the original; an honest copy already matches and stays untouched.

kind "pitch": speed and pitch changed together — undone exactly by playing slower (files.play_rate).
kind "tempo": the pitch was kept — not corrected yet; such a version goes to «Проверить»."""

from __future__ import annotations

import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np

from ..library.probe import ffmpeg_bin

SR, WIN, HOP = 8000, 1024, 80  # 10 ms frames
MIN_DIFF_MS = 600  # closer to the store's length: nothing to undo (it rounds to a second)
MAX_RATIO = 0.04  # 4 %: beyond that it is «ускорена» by the length alone (scoring.duration_far)
# sure: undone, it is close to the preview, AND the mismatch shrank a lot (an honest copy only gets worse undone)
SURE_SIM, SURE_GAIN, SURE_SHRINK = 0.85, 0.1, 3.0
STEP, SPAN = 0.001, 0.006  # rates tried around the length's guess (the store's second = ±0.4 % on 2 min)


@dataclass
class Speed:
    kind: str  # "pitch" | "tempo"
    rate: float  # playback rate that undoes it: < 1 = it was sped up
    before: float  # likeness to the preview as it is
    after: float  # … undone

    @property
    def pct(self) -> float:
        return (1 / self.rate - 1) * 100

    def to_json(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_json(d: dict | None) -> Speed | None:
        try:
            return Speed(str(d["kind"]), float(d["rate"]), float(d["before"]), float(d["after"])) if d else None
        except (KeyError, TypeError, ValueError):
            return None


def _decode(path: Path, start: float = 0.0, dur: float | None = None, af: str | None = None) -> np.ndarray:
    cmd = [ffmpeg_bin(), "-v", "error", "-nostdin", "-threads", "1"]
    if start > 0:
        cmd += ["-ss", f"{start:.3f}"]
    if dur:
        cmd += ["-t", f"{dur:.3f}"]
    cmd += ["-i", str(path), "-map", "0:a:0", "-ac", "1", "-ar", str(SR)]
    if af:
        cmd += ["-af", af]
    cmd += ["-f", "f32le", "-"]
    out = subprocess.run(cmd, capture_output=True, timeout=60).stdout
    return np.frombuffer(out[: len(out) // 4 * 4], np.float32)


def _frames(x: np.ndarray) -> np.ndarray:
    """Log spectrum per 10 ms, each frame centred and unit length: a cosine per frame is the likeness."""
    if len(x) < WIN * 2:
        return np.zeros((0, 1), np.float32)
    fr = np.lib.stride_tricks.sliding_window_view(x, WIN)[::HOP] * np.hanning(WIN).astype(np.float32)
    m = np.log1p(np.abs(np.fft.rfft(fr, axis=1))[:, 4:300]).astype(np.float32)
    m -= m.mean(1, keepdims=True)
    return m / (np.linalg.norm(m, axis=1, keepdims=True) + 1e-9)


def _best(ref: np.ndarray, f: np.ndarray, lo: int = 0, hi: int | None = None, step: int = 1) -> tuple[float, int]:
    """(likeness, frame) of the best place of ref inside f, its start searched in [lo, hi)."""
    n = len(ref)
    hi = min(len(f) - n + 1, hi if hi is not None else len(f))
    best = (-1.0, 0)
    for s in range(max(0, lo), hi, step):
        c = float(np.einsum("ij,ij->", ref, f[s:s + n])) / n
        if c > best[0]:
            best = (c, s)
    return best


def check(preview: Path, path: Path, file_ms: int, canon_ms: int) -> Speed | None:
    """A Speed when the file is sure to be the original sped up (or slowed); None: untouched, or not sure."""
    if not canon_ms or not file_ms or abs(file_ms - canon_ms) < MIN_DIFF_MS:
        return None
    guess = file_ms / canon_ms
    if abs(guess - 1) > MAX_RATIO:
        return None
    ref = _frames(_decode(preview))[50:2550]  # past the fade-in, up to 25 s
    if len(ref) < 500:  # a cut preview (~8 s and less) says too little
        return None
    whole = _frames(_decode(path))
    if len(whole) < len(ref):
        return None
    coarse = _best(ref, whole, step=4)
    before, at = _best(ref, whole, coarse[1] - 8, coarse[1] + 9)
    if before >= SURE_SIM:
        return None  # it is the recording as it is
    t0 = at * HOP / SR  # where the preview sits in the file; in the undone file it moves to t0 / rate
    seg0 = max(0.0, t0 - 4)
    seg_len = len(ref) * HOP / SR * 1.06 + 8

    def likeness(kind: str, rate: float) -> float:
        # the filter runs before -ar: bring it to SR first, or asetrate reads another rate
        af = f"aresample={SR},asetrate={SR * rate:.3f},aresample={SR}" if kind == "pitch" else f"aresample={SR},atempo={rate:.5f}"
        f = _frames(_decode(path, seg0, seg_len, af))
        mid = int(round((t0 - seg0) / rate * SR / HOP))
        return _best(ref, f, mid - 150, mid + 151, step=2)[0]

    found: Speed | None = None
    for kind in ("pitch", "tempo"):
        n = round(SPAN / STEP / 2)
        sims = {r: likeness(kind, r) for r in (round(guess + 2 * k * STEP, 4) for k in range(-n, n + 1))}
        top = max(sims, key=sims.__getitem__)  # every second rate first, then its neighbours
        sims |= {r: likeness(kind, r) for r in (round(top - STEP, 4), round(top + STEP, 4)) if r not in sims}
        r = max(sims, key=sims.__getitem__)
        if found is None or sims[r] > found.after:
            found = Speed(kind, r, round(before, 3), round(sims[r], 3))
        if found.after >= 0.95:
            break  # the pitch kind fits all but exactly: the other one cannot be it
    if (found and found.after >= SURE_SIM and found.after - found.before >= SURE_GAIN
            and (1 - found.after) * SURE_SHRINK <= 1 - found.before):
        return found
    return None
