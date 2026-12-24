"""Post-download audio checks: fake lossless (spectral cutoff) and censorship gaps (heuristic)."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

from ..library.probe import ffmpeg_bin


def _mean_db(path: Path, af: str) -> float | None:
    r = subprocess.run([ffmpeg_bin(), "-nostdin", "-hide_banner", "-i", str(path), "-map", "0:a:0", "-t", "120",
                        "-af", f"{af},volumedetect", "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = re.search(r"mean_volume:\s*(-?[\d.]+) dB", r.stderr)
    return float(m.group(1)) if m else None


# brick-wall high-pass: zero every FFT bin below 16.5 kHz (IIR filters leak too much to see a codec cutoff)
_ABOVE_16K = ("afftfilt=real='re*gte(b*sr/(2*nb)\\,16500)':imag='im*gte(b*sr/(2*nb)\\,16500)':win_size=4096")


def is_fake_lossless(path: Path) -> bool:
    """A 'FLAC' transcoded from a lossy file has (almost) nothing above ~16 kHz: the encoder's low-pass.
    Compare the energy above 16.5 kHz with the 4-8 kHz band; real recordings stay within ~45 dB."""
    hi = _mean_db(path, _ABOVE_16K)
    mid = _mean_db(path, "highpass=f=4000,lowpass=f=8000")
    if hi is None or mid is None or mid < -60:  # near-silent: can't tell
        return False
    return (mid - hi) > 50


def censor_gaps(path: Path) -> int:
    """Count 0.2-1.5 s holes (a sudden >= 25 dB drop and recovery) in the middle of a track: the typical
    shape of muted words in clean edits. A secondary signal only."""
    step = 0.05  # 400 samples at 8 kHz
    r = subprocess.run([ffmpeg_bin(), "-nostdin", "-hide_banner", "-i", str(path), "-map", "0:a:0",
                        "-af", "aresample=8000,asetnsamples=n=400,astats=metadata=1:reset=1,"
                               "ametadata=print:key=lavfi.astats.Overall.RMS_level",
                        "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    lv = [-120.0 if x == "-inf" else float(x) for x in re.findall(r"RMS_level=(-?[\d.]+|-inf)", r.stderr)]
    if len(lv) < 200:
        return 0
    gaps = 0
    i, end = int(len(lv) * 0.1), int(len(lv) * 0.9)
    while i < end:
        ctx = sorted(lv[max(0, i - 20): i - 2] + lv[i + 3: i + 21])  # ~1 s of context on each side
        median = ctx[len(ctx) // 2] if ctx else -120
        if median > -35 and lv[i] < median - 25:
            j = i
            while j < end and lv[j] < median - 25:
                j += 1
            if 0.2 <= (j - i) * step <= 1.5:
                gaps += 1
            i = j
        i += 1
    return gaps


# ---------------------------------------------------------------- censorship vs a reference (2026-12-05)
# Modern clean edits mute only the voice (the beat goes on), reverse it or bleep it: the blind gap counter above
# sees none of that. With a reference recording of the same song (the Deezer preview of the explicit canon,
# or another candidate) it is visible: at the muted word the candidate is much quieter in the voice band
# than the reference, while around it both agree.

FRAME_S = 0.05


_ENV_CACHE: dict[tuple, list[float]] = {}  # the same file is measured by censored_vs and lost_words: decode once


def envelope(path: Path, band: tuple[int, int] | None = None, limit_s: float | None = None) -> list[float]:
    """RMS level (dB) per 50 ms of the mono mixdown, optionally of one band only."""
    try:
        st = path.stat()
        key = (str(path), st.st_size, st.st_mtime_ns, band, limit_s)
    except OSError:
        key = None
    if key is not None and (hit := _ENV_CACHE.get(key)) is not None:  # one step: memory.tidy may empty it meanwhile
        return hit
    out = _envelope(path, band, limit_s)
    if key is not None:
        if len(_ENV_CACHE) >= 24:
            _ENV_CACHE.pop(next(iter(_ENV_CACHE), None), None)
        _ENV_CACHE[key] = out
    return out


def _envelope(path: Path, band: tuple[int, int] | None, limit_s: float | None) -> list[float]:
    af = "aresample=8000,pan=mono|c0=0.5*c0+0.5*c1" if _channels(path) > 1 else "aresample=8000"
    if band:
        af += f",highpass=f={band[0]}:poles=2,lowpass=f={band[1]}:poles=2"
    af += ",asetnsamples=n=400,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level"
    args = [ffmpeg_bin(), "-nostdin", "-hide_banner", "-i", str(path), "-map", "0:a:0"]
    if limit_s:
        args += ["-t", str(limit_s)]
    r = subprocess.run([*args, "-af", af, "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    return [-120.0 if x == "-inf" else max(-120.0, float(x)) for x in re.findall(r"RMS_level=(-?[\d.]+|-inf)", r.stderr)]


def _channels(path: Path) -> int:
    r = subprocess.run([ffmpeg_bin(), "-nostdin", "-hide_banner", "-i", str(path)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = re.search(r"Audio:.*?(mono|stereo|(\d+) channels)", r.stderr)
    return 1 if m and m.group(1) == "mono" else 2


def align(ref: list[float], cand: list[float], min_overlap: int = 200) -> tuple[int, float]:
    """(offset, correlation): ref[i] ~ cand[i + offset]. Pearson over the overlap, best offset."""
    def norm(v):
        m = sum(v) / len(v)
        return [x - m for x in v]

    r, c = norm(ref), norm(cand)
    best, best_off = -1.0, 0
    for off in range(-(len(r) - min_overlap), len(c) - min_overlap + 1):
        i0, j0 = max(0, -off), max(0, off)
        n = min(len(r) - i0, len(c) - j0)
        if n < min_overlap:
            continue
        a, b = r[i0:i0 + n], c[j0:j0 + n]
        sab = sum(x * y for x, y in zip(a, b, strict=True))
        saa = sum(x * x for x in a)
        sbb = sum(y * y for y in b)
        corr = sab / ((saa * sbb) ** 0.5 or 1)
        if corr > best:
            best, best_off = corr, off
    return best_off, best


def holes(ref: list[float], cand: list[float], offset: int, drop_db: float = 9.0,
          both: bool = False) -> list[tuple[float, float]]:
    """Places (seconds in `ref`) where `cand` loses ≥ drop_db against the reference for 0.15–1.5 s while the
    two agree within a few dB around: a muted / reversed / bleeped word in the voice band."""
    pairs = [(i, ref[i] - cand[i + offset]) for i in range(len(ref)) if 0 <= i + offset < len(cand)]
    if len(pairs) < 100:
        return []
    diffs = sorted(d for _, d in pairs)
    gain = diffs[len(diffs) // 2]  # overall level difference (another master / loudness)
    loud = sorted(ref)[int(len(ref) * 0.3)]  # the quieter 30 % of the reference does not count (pauses)
    d = [(i, abs(dd - gain) if both else dd - gain) for i, dd in pairs]  # both: a bleep is louder, not quieter
    out = []
    k = 0
    while k < len(d):
        i, x = d[k]
        if x >= drop_db and ref[i] >= loud:
            j = k
            while j < len(d) and d[j][1] >= drop_db * 0.6:
                j += 1
            n = j - k
            ctx = [abs(v) for _, v in d[max(0, k - 20):k - 2] + d[j + 2:j + 20]]
            ctx.sort()
            calm = ctx[len(ctx) // 2] if ctx else 99
            if 3 <= n <= 30 and calm < 4.0:
                out.append((round(i * FRAME_S, 2), round(n * FRAME_S, 2)))
            k = j
        k += 1
    return out


VOICE = (300, 3400)


def _clip(v: list[float]) -> list[float]:
    """Clipped to the track's own 25th–99th percentile: a muted word becomes «a quiet frame», not an outlier
    that drags the alignment, while the rhythm of the envelope (what aligns) stays."""
    sv = sorted(v)
    lo, hi = sv[int(len(sv) * 0.25)], sv[min(len(sv) - 1, int(len(sv) * 0.99))]
    return [min(hi, max(lo, x)) for x in v]


def censored_vs(reference: Path, candidate: Path) -> tuple[int, float]:
    """(number of censored-looking holes in `candidate`, envelope correlation used to align). The reference
    may be a 30 s preview: only the overlapping part is judged. corr < 0.5 = could not align (say nothing)."""
    ref = envelope(reference, VOICE)
    cand = envelope(candidate, VOICE)
    if len(ref) < 100 or len(cand) < 100:
        return 0, 0.0
    full_r, full_c = envelope(reference), envelope(candidate)
    off, corr = align(_clip(full_r), _clip(full_c))  # the holes themselves must not steer it
    if corr < 0.5:
        return 0, corr
    return len(holes(ref, cand, off, both=True)), corr



# ---------------------------------------------------------------- versions against each other (2026-12-05)
# The Deezer preview is not a safe reference: for «Козловский» it carries the same edit as YouTube Music (muted
# «шишки»). Full versions from different sources are compared instead: where one is ≥ 9 dB quieter in the voice
# band for a word's length while the two agree around, that one lost a word. Direction matters — the louder one
# kept it.

def _envelopes(path: Path, memo: dict) -> tuple[list[float], list[float]]:
    key = str(path)
    if key not in memo:
        memo[key] = (envelope(path, VOICE), envelope(path))
    return memo[key]


def align_near(a: list[float], b: list[float], max_shift: int = 200) -> tuple[int, float]:
    """Like align() for two full versions of one song: offsets within ±max_shift frames (±10 s) and an overlap
    of ≥ 80 %, so a short chance match far away (a chorus 2 min later) cannot win. Cheap: ~400 offsets."""
    def norm(v):
        m = sum(v) / len(v)
        return [x - m for x in v]

    r, c = norm(a), norm(b)
    need = int(min(len(r), len(c)) * 0.8)
    best, best_off = -1.0, 0
    for off in range(-max_shift, max_shift + 1):
        i0, j0 = max(0, -off), max(0, off)
        n = min(len(r) - i0, len(c) - j0)
        if n < need or n < 100:
            continue
        x, y = r[i0:i0 + n], c[j0:j0 + n]
        sxy = sum(p * q for p, q in zip(x, y, strict=True))
        sxx = sum(p * p for p in x)
        syy = sum(q * q for q in y)
        corr = sxy / ((sxx * syy) ** 0.5 or 1)
        if corr > best:
            best, best_off = corr, off
    return best_off, best


def lost_words(a: Path, b: Path, memo: dict | None = None) -> tuple[list[tuple[float, float]], list[tuple[float, float]], float]:
    """(words `a` lost against `b`, words `b` lost against `a`, alignment correlation). Times in seconds of the
    version that kept the word. corr < 0.8 = not the same recording: ([], [], corr)."""
    memo = {} if memo is None else memo
    av, af = _envelopes(a, memo)
    bv, bf = _envelopes(b, memo)
    if len(af) < 100 or len(bf) < 100:
        return [], [], 0.0
    off, corr = align_near(_clip(af), _clip(bf))  # a[i] ~ b[i + off]
    if corr < 0.8:
        return [], [], corr
    return holes(bv, av, -off), holes(av, bv, off), corr
