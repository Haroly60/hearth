"""Post-download audio checks: fake lossless (spectral cutoff) and censorship gaps (heuristic)."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

from ..library.probe import ffmpeg_bin


def _mean_db(path: Path, af: str) -> float | None:
    r = subprocess.run([ffmpeg_bin(), "-nostdin", "-hide_banner", "-i", str(path), "-map", "0:a:0", "-t", "120",
                        "-af", f"{af},volumedetect", "-f", "null", "-"], capture_output=True, text=True)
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
                        "-f", "null", "-"], capture_output=True, text=True)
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
