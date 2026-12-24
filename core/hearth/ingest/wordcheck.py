"""Changed words between two versions of one recording (2026-12-05, madk1d «Барыга»).

The store master of «Барыга» (Deezer, YouTube Music) has «барыга» in the first two choruses replaced by a
muffled sound only ~2 dB quieter than the word: the level-based check (audiocheck.lost_words, ≥ 9 dB) saw
nothing. What does show is the *spectrum*: per 80 ms the two versions' mel spectra correlate ≥ 0.9 everywhere,
and ~0.2 exactly on the changed word. A muted, reversed, bleeped or re-sung word all look like that.

Which side lost the word is decided in the pipeline (verdicts): other versions vote, and a side clearly quieter
in the span (overall and in the 2–5 kHz consonant band) lost it. The lyrics' timings limit it to lines with a
swear / drug word, so a different mix elsewhere is not a «censored word».
"""

from __future__ import annotations

import subprocess
import threading
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from ..library.probe import ffmpeg_bin

SR = 16000
HOP = 160  # 10 ms frames
NFFT = 512
FPS = SR / HOP
N_MELS = 40
WIN = 8  # frames per compared patch (80 ms)
LOW = 0.45  # patch correlation below this = the versions differ here
CALM = 0.7  # ...while around it they agree at least this well
MIN_CORR = 0.8  # alignment of the loudness curves: below = not the same recording
RESUNG_CORR = 0.6  # …unless the store version is known to be re-sung (compare / edit_groups)


def _mel_bank() -> tuple[np.ndarray, np.ndarray]:
    def mel(f):
        return 2595 * np.log10(1 + f / 700)

    def imel(m):
        return 700 * (10 ** (m / 2595) - 1)

    pts = imel(np.linspace(mel(200), mel(5000), N_MELS + 2))
    f = np.fft.rfftfreq(NFFT, 1 / SR)
    fb = np.zeros((N_MELS, len(f)), np.float32)
    for i in range(N_MELS):
        a, b, c = pts[i:i + 3]
        fb[i] = np.clip(np.minimum((f - a) / (b - a), (c - f) / (c - b)), 0, None)
    return fb, pts[1:-1]


_FB, _CENTERS = _mel_bank()
_HI = _CENTERS >= 2000  # consonants: what a muffled / muted word loses first


@dataclass
class Spec:
    mel: np.ndarray  # frames × N_MELS, log10 power, each band minus its median (another master's EQ cancels)
    level: np.ndarray  # dB per frame (all bands)
    hi: np.ndarray  # dB per frame (2–5 kHz)


_CACHE: dict[tuple, Spec] = {}
_LOCK = threading.Lock()


def spec(path: Path) -> Spec:
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    with _LOCK:
        if (hit := _CACHE.get(key)) is not None:  # one step: memory.tidy may empty it meanwhile
            return hit
    raw = subprocess.run([ffmpeg_bin(), "-nostdin", "-v", "quiet", "-i", str(path), "-map", "0:a:0", "-ac", "1",
                          "-ar", str(SR), "-f", "f32le", "-"], capture_output=True).stdout
    x = np.frombuffer(raw, np.float32)
    n = max(0, (len(x) - NFFT) // HOP)
    if n < 200:
        out = Spec(np.zeros((0, N_MELS), np.float32), np.zeros(0), np.zeros(0))
    else:
        win = np.hanning(NFFT).astype(np.float32)
        pw = np.empty((n, N_MELS), np.float32)
        for s in range(0, n, 512):  # in chunks: a 4-minute song is ~24k frames (by 4096: 75 MB at once, times 4 files)
            idx = (np.arange(s, min(n, s + 512)) * HOP)[:, None] + np.arange(NFFT)[None, :]
            p = np.abs(np.fft.rfft(x[idx] * win, axis=1)) ** 2
            pw[s:s + len(idx)] = p @ _FB.T
        lg = np.log10(pw + 1e-9)
        level = 10 * np.log10(pw.sum(1) + 1e-9)
        hi = 10 * np.log10(pw[:, _HI].sum(1) + 1e-9)
        out = Spec(lg - np.median(lg, axis=0), level, hi)
    with _LOCK:
        if len(_CACHE) >= 16:
            _CACHE.pop(next(iter(_CACHE), None), None)
        _CACHE[key] = out
    return out


def _clip(v: np.ndarray) -> np.ndarray:
    lo, hi = np.percentile(v, [25, 99])
    return np.clip(v, lo, hi)


def align(a: Spec, b: Spec, max_shift_s: float = 10.0) -> tuple[int, float]:
    """(offset in frames, correlation): a[i] ~ b[i + offset]. Loudness curves at 50 ms, ±10 s, overlap ≥ 80 %."""
    k = 5
    ca, cb = a.mel.mean(1), b.mel.mean(1)  # mean log-mel: the bass does not drown the voice as in a power sum
    ea = _clip(ca[:len(ca) // k * k].reshape(-1, k).mean(1))
    eb = _clip(cb[:len(cb) // k * k].reshape(-1, k).mean(1))
    ea, eb = ea - ea.mean(), eb - eb.mean()
    need = int(min(len(ea), len(eb)) * 0.8)
    best, off = -1.0, 0
    m = int(max_shift_s * FPS / k)
    for o in range(-m, m + 1):
        i0, j0 = max(0, -o), max(0, o)
        n = min(len(ea) - i0, len(eb) - j0)
        if n < need or n < 40:
            continue
        x, y = ea[i0:i0 + n], eb[j0:j0 + n]
        c = float(x @ y / ((np.sqrt((x @ x) * (y @ y))) or 1))
        if c > best:
            best, off = c, o
    if best < 0:
        return 0, best
    # refine to 10 ms on the full-rate curve
    la, lb = _clip(ca), _clip(cb)
    fine, fo = -1.0, off * k
    for o in range(off * k - k, off * k + k + 1):
        i0, j0 = max(0, -o), max(0, o)
        n = min(len(la) - i0, len(lb) - j0)
        if n < 200:
            continue
        x, y = la[i0:i0 + n] - la[i0:i0 + n].mean(), lb[j0:j0 + n] - lb[j0:j0 + n].mean()
        c = float(x @ y / ((np.sqrt((x @ x) * (y @ y))) or 1))
        if c > fine:
            fine, fo = c, o
    return fo, best


def _patch_corr(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Pearson correlation of WIN-frame patches (WIN × N_MELS values) starting at every frame."""
    nv = WIN * x.shape[1]

    def wsum(v):
        c = np.concatenate([np.zeros(1), np.cumsum(v.sum(1, dtype=np.float64))])
        return c[WIN:] - c[:-WIN]

    sx, sy = wsum(x), wsum(y)
    sxx, syy, sxy = wsum(x * x), wsum(y * y), wsum(x * y)
    cov = sxy - sx * sy / nv
    var = (sxx - sx * sx / nv) * (syy - sy * sy / nv)
    return cov / np.sqrt(np.maximum(var, 1e-12))


@dataclass
class Diff:
    t_a: float  # seconds in a
    t_b: float  # seconds in b
    dur: float
    d_level: float  # dB, a − b over the span
    d_hi: float  # dB, a − b in 2–5 kHz


@dataclass
class Compared:
    offset: float  # seconds: b time = a time + offset
    corr: float
    diffs: list[Diff] = field(default_factory=list)

    @property
    def same_recording(self) -> bool:
        return self.corr >= MIN_CORR


def compare(a: Path, b: Path, min_corr: float = MIN_CORR) -> Compared:
    """Spans of 0.15–1.5 s where two versions of one recording sound different (spectrum) while they agree
    around them. corr < min_corr = not the same recording: no diffs. A re-sung edit (ПАРАНОЙЯ «Шофёр»: 19
    changed spots + a spoken disclaimer over the intro) aligns at only ~0.78: RESUNG_CORR when the canon's
    lyrics say it is an edit."""
    sa, sb = spec(a), spec(b)
    if len(sa.level) < 200 or len(sb.level) < 200:
        return Compared(0.0, 0.0)
    off, corr = align(sa, sb)
    if corr < min_corr:
        return Compared(off / FPS, corr)
    i0, j0 = max(0, -off), max(0, off)
    n = min(len(sa.level) - i0, len(sb.level) - j0)
    A = sa.mel[i0:i0 + n]
    # small drift between encodes / resamplers: best of ±3 frames per patch
    sims = np.full(n - WIN + 1, -1.0)
    for d in range(-3, 4):
        lo, hi = max(0, -(j0 + d)), min(n, len(sb.level) - (j0 + d))
        if hi - lo < WIN:
            continue
        c = _patch_corr(A[lo:hi], sb.mel[j0 + d + lo:j0 + d + hi])
        sims[lo:lo + len(c)] = np.maximum(sims[lo:lo + len(c)], c)
    la, lb = sa.level[i0:i0 + n], sb.level[j0:j0 + n]
    # pauses / fades: two noise floors never match. Mean log-mel, not power: the bass would hide a word
    va, vb = sa.mel[i0:i0 + n].mean(1), sb.mel[j0 + 0:j0 + n].mean(1)
    vmax = np.maximum(va[:len(vb)], vb[:len(va)])
    loud = np.percentile(vmax, 5) + 0.1  # only near-silence is out: words often sit in a thinner part of the beat
    out = Compared(off / FPS, corr)
    # a plain volume drop keeps the spectrum's shape (Pearson does not see it): the level difference too.
    # Bands are median-normalised per version, so another master's gain is already gone; 0.6 = 6 dB.
    dv = np.convolve(va - vb, np.ones(WIN) / WIN, mode="valid")
    bad = (sims < LOW) | (np.abs(dv) >= 0.6)
    k = 0
    while k < len(bad):
        if not bad[k]:
            k += 1
            continue
        j = k
        while j < len(bad) and (bad[j] or (j + 10 < len(bad) and bad[j + 1:j + 10].any())):  # 0.1 s gaps join
            j += 1
        s, e = k, j + WIN - 1  # the last bad patch reaches WIN-1 frames further
        dur = (e - s) / FPS
        ctx = np.concatenate([sims[max(0, s - 60):max(0, s - 10)], sims[j + 10:j + 60]])
        if 0.15 <= dur <= 1.5 and len(ctx) >= 20 and np.median(ctx) >= CALM and vmax[s:e].mean() >= loud:
            pa = 10 * np.log10(np.mean(10 ** (la[s:e] / 10)))
            pb = 10 * np.log10(np.mean(10 ** (lb[s:e] / 10)))
            ha = 10 * np.log10(np.mean(10 ** (sa.hi[i0 + s:i0 + e] / 10)))
            hb = 10 * np.log10(np.mean(10 ** (sb.hi[j0 + s:j0 + e] / 10)))
            out.diffs.append(Diff(round((i0 + s) / FPS, 2), round((j0 + s) / FPS, 2), round(dur, 2),
                                  round(pa - pb, 1), round(ha - hb, 1)))
        k = j + 1
    return out


# ---------------------------------------------------------------- who lost the word

QUIETER = (1.0, 2.0)  # dB overall, dB in 2–5 kHz: a side quieter by both lost the word (muted / muffled)


def _quieter(d_level: float, d_hi: float) -> float:
    """How sure side a is the muted / muffled one: 2 = a lot quieter overall (Pharaoh «Дико, например» on
    YouTube: −8.6 dB, the beat's 2–5 kHz stays) or in the consonants («Барыга»: −2.7 / −5.4 dB); 0.5 = a little
    quieter in both — only a tie-break against other versions' votes (alone it can point the wrong way: the
    edit of «Барыга» is louder at 45.9 s); 0 = not."""
    if d_level <= -4.0 or (d_level <= -1.5 and d_hi <= -4.0):
        return 2
    return 0.5 if d_level <= -QUIETER[0] and d_hi <= -QUIETER[1] else 0


@dataclass
class Verdict:
    lost: list[float] = field(default_factory=list)  # seconds (own time) of words this version lost
    unsure: list[float] = field(default_factory=list)  # differs from another version, side not decided


def in_windows(t: float, windows: list[tuple[float, float]] | None) -> bool:
    return windows is None or any(a - 1.0 <= t <= b + 0.5 for a, b in windows)


def verdicts(n: int, pairs: dict[tuple[int, int], Compared], windows: list[tuple[float, float]] | None) -> list[Verdict]:
    """Every difference between versions i and j gets a side: each other version k that is the same recording
    votes for the side it sounds like there, and a side clearly quieter there (_quieter) loses up to two. More votes against
    = lost the word; a tie = unsure (the pipeline fetches another version). `windows`: lyrics lines with a
    swear / drug word (seconds) — differences elsewhere are not censorship; None = no timings, all count."""
    def get(i: int, j: int) -> Compared | None:
        if (i, j) in pairs:
            c = pairs[(i, j)]
        elif (j, i) in pairs:
            c = pairs[(j, i)]
            c = Compared(-c.offset, c.corr, [Diff(d.t_b, d.t_a, d.dur, -d.d_level, -d.d_hi) for d in c.diffs])
        else:
            return None
        return None if other_mix(c, windows) else c

    def differs(i: int, k: int, t: float, dur: float) -> bool | None:
        c = get(i, k)
        if c is None or not c.same_recording:
            return None
        return any(d.t_a - 0.3 <= t + dur and t - 0.3 <= d.t_a + d.dur for d in c.diffs)

    # a version clearly quieter on a sensitive line than another copy of the recording is an edit whatever else is
    # said: its vote counts nowhere (two YouTube copies of the 9mice store edit outvoted the artist's own
    # SoundCloud original on an unclear spot, 2026-12-06)
    muted: set[int] = set()
    for i in range(n):
        for j in range(i + 1, n):
            c = get(i, j)
            if c is None or not c.same_recording:
                continue
            for d in c.diffs:
                if in_windows(d.t_a, windows) or in_windows(d.t_b, windows):
                    if _quieter(d.d_level, d.d_hi) >= 2:
                        muted.add(i)
                    if _quieter(-d.d_level, -d.d_hi) >= 2:
                        muted.add(j)

    out = [Verdict() for _ in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            c = get(i, j)
            if c is None or not c.same_recording:
                continue
            for d in c.diffs:
                if not (in_windows(d.t_a, windows) or in_windows(d.t_b, windows)):
                    continue
                against_i = against_j = 0.0
                votes = 0
                for k in range(n):
                    if k in (i, j) or k in muted:
                        continue
                    di, dj = differs(i, k, d.t_a, d.dur), differs(j, k, d.t_b, d.dur)
                    if di is None or dj is None or di == dj:
                        continue
                    votes += 1
                    if di:
                        against_i += 1
                    else:
                        against_j += 1
                # the sound itself outweighs one more copy (two uploads of one edit must not outvote the
                # one original mirror); a slight difference alone decides nothing
                against_i += _quieter(d.d_level, d.d_hi)
                against_j += _quieter(-d.d_level, -d.d_hi)
                margin = against_i - against_j
                sure = abs(margin) >= 2 or (margin != 0 and votes > 0)
                if sure and margin > 0:
                    out[i].lost.append(d.t_a)
                elif sure and margin < 0:
                    out[j].lost.append(d.t_b)
                else:
                    out[i].unsure.append(d.t_a)
                    out[j].unsure.append(d.t_b)
    for v in out:  # one word found against several versions counts once
        v.lost = _dedup(v.lost)
        v.unsure = [t for t in _dedup(v.unsure) if not any(abs(t - x) < 0.6 for x in v.lost)]
    return out


def other_mix(c: Compared, windows: list[tuple[float, float]] | None) -> bool:
    """Differences all over the song, not on the lines with swear / drug words: another mix or master (a hitparad
    upload of Платина «Случайна» has louder ad-libs in 23 places), not a censored copy — it neither votes nor
    gets a verdict. A censored copy differs on those lines (Барыга 6 of 6, Герострат 3 of 5, Козловский 3 of 4)."""
    if windows is None:
        return len(c.diffs) >= 10
    inside = sum(1 for d in c.diffs if in_windows(d.t_a, windows) or in_windows(d.t_b, windows))
    outside = len(c.diffs) - inside
    return outside >= 4 and outside > 2 * inside


def _dedup(ts: list[float]) -> list[float]:
    out: list[float] = []
    for t in sorted(ts):
        if not out or t - out[-1] >= 0.6:
            out.append(t)
    return out


# ---------------------------------------------------------------- re-sung edits

RESUNG_DIFFS = 3  # changed spots between two versions of one beat: other words sung


def edit_groups(n: int, pairs: dict[tuple[int, int], Compared], store: set[int],
                uploaded: list[int | None]) -> tuple[set[int], set[int], dict[int, int]]:
    """When the canon is a known edit with other words sung (canon.extra.edited): versions fall into groups of
    copies; two groups over one beat (corr ≥ RESUNG_CORR) that differ in ≥ RESUNG_DIFFS spots are the edit and
    the original. The edit is the group with a store copy (YouTube «Provided to YouTube» = the label's current
    master), else the group uploaded later (≥ 7 days). Returns (edit, original, changed spots per edit version)."""
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    for (i, j), c in pairs.items():
        if c.corr >= 0.95 and len(c.diffs) <= 1:
            parent[find(i)] = find(j)
    groups: dict[int, set[int]] = {}
    for k in range(n):
        groups.setdefault(find(k), set()).add(k)
    edit: set[int] = set()
    orig: set[int] = set()
    spots: dict[int, int] = {}
    for (i, j), c in pairs.items():
        gi, gj = find(i), find(j)
        if gi == gj or c.corr < RESUNG_CORR or len(c.diffs) < RESUNG_DIFFS:
            continue
        a, b = groups[gi], groups[gj]
        sa, sb = bool(a & store), bool(b & store)
        if sa != sb:
            e, o = (a, b) if sa else (b, a)
        else:
            da = min((uploaded[k] for k in a if uploaded[k]), default=None)
            db = min((uploaded[k] for k in b if uploaded[k]), default=None)
            if da is None or db is None or abs(da - db) < 7 * 86400:
                continue
            e, o = (a, b) if da > db else (b, a)
        if e & orig or o & edit:
            continue  # contradicting evidence: decide nothing for these
        edit |= e
        orig |= o
        for k in e:
            spots[k] = max(spots.get(k, 0), len(c.diffs))
    return edit, orig, spots
