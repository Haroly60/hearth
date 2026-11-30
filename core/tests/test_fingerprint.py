import random
import subprocess

import pytest

from hearth.metadata.fingerprint import MATCH_SIM, MISMATCH_SIM, Fingerprinter, correlate


def test_correlate_finds_offset_and_rejects_noise():
    rnd = random.Random(1)
    a = [rnd.getrandbits(32) for _ in range(1500)]
    # a "preview": 240 frames from the middle with a few flipped bits (lossy re-encode)
    b = [x ^ (1 << rnd.randrange(32)) if rnd.random() < 0.3 else x for x in a[600:840]]
    sim, off = correlate(a, b)
    assert off == 600 and sim > 0.95
    noise = [rnd.getrandbits(32) for _ in range(240)]
    assert correlate(a, noise)[0] < MISMATCH_SIM


@pytest.mark.skipif(not Fingerprinter().available, reason="no fpcalc and no ffmpeg chromaprint")
def test_real_preview_matches_its_track_and_not_another(tmp_path):
    def tone(path, f1, f2, start=0, secs=200):
        expr = f"sin(2*PI*{f1}*t)*0.5*(1+sin(2*PI*0.3*t))+sin(2*PI*{f2}*t)*0.3*gt(t\\,{start + 3})"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"aevalsrc='{expr}':s=44100:d={secs}",
                        "-af", "aecho=0.8:0.5:60:0.4,tremolo=f=2.3", "-b:a", "192k", str(path)], check=True)

    fpr = Fingerprinter()
    full = tmp_path / "full.mp3"
    other = tmp_path / "other.mp3"
    tone(full, 440, 660)
    tone(other, 300, 950)
    preview = tmp_path / "preview.mp3"  # 30 s from the middle, re-encoded at a lower bitrate like store previews
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "90", "-t", "30", "-i", str(full), "-b:a", "128k", str(preview)], check=True)
    a, o, p = fpr.compute(full), fpr.compute(other), fpr.compute(preview, 60)
    assert correlate(a.raw, p.raw)[0] >= MATCH_SIM
    assert correlate(o.raw, p.raw)[0] < MATCH_SIM
