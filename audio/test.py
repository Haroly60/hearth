"""The prototype against known sounds, without a sound card.  cd core; .venv/bin/python -P ../audio/test.py"""
import subprocess
import tempfile
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
SR = 44100
bad = 0


def ok(name, good, more=""):
    global bad
    bad += not good
    print("ok  " if good else "FAIL", name, more)


def render(cmds):
    out = tmp / "o.f32"
    r = subprocess.run([HERE / "hearth-audio", "--render", out], input="\n".join("\t".join(map(str, c)) for c in cmds) + "\n\n", text=True, capture_output=True, timeout=60)
    return np.fromfile(out, np.float32).reshape(-1, 2)[:, 0].astype(float), [x.split("\t") for x in r.stdout.splitlines()]


def enc(x, name, *args):
    raw = np.repeat((x * 32767).round().astype("<i2")[:, None], 2, 1).tobytes()
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(SR), "-ac", "2", "-i", "-", *args, tmp / name], input=raw, check=True)
    return tmp / name


with tempfile.TemporaryDirectory() as d:
    tmp = Path(d)
    n = SR * 24
    t = np.arange(n) / SR
    x = 0.3 * np.sin(2 * np.pi * 220 * t) + 0.2 * np.sin(2 * np.pi * 331.7 * t + 1)
    cut = SR * 12 + 777
    for ext, args in {"flac": [], "mp3": ["-b:a", "320k"], "m4a": ["-c:a", "aac", "-b:a", "256k"], "opus": ["-c:a", "libopus", "-b:a", "192k"]}.items():
        a, b = enc(x[:cut], f"a.{ext}", *args), enc(x[cut:], f"b.{ext}", *args)
        y, ev = render([("volume", 1), ("play", "a", a, 0, 0, 1, 1), ("next", "b", b, 0, 1, 1)])
        want, at = x, cut
        if ext == "m4a":  # ffmpeg's own AAC encoder is far from the original in the middle too: against what the two files hold
            one = [np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-ac", "2", "-f", "f32le", "-"], capture_output=True).stdout, np.float32)[::2] for f in (a, b)]
            # the header counts in ms: the cut is up to half a millisecond off, as in Chromium
            end = int(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=duration_ts", "-of", "csv=p=0", a], capture_output=True, text=True).stdout.strip(", \n"))
            ok("  the m4a cut is within a millisecond", abs(end - cut) < 44, f"{end - cut:+d} samples")
            want, at = np.concatenate([one[0][:end], one[1]]), end
        w = slice(at - 400, at + 400)
        # the wave goes on through the join as if it had never been cut
        err = np.abs(y[w] - want[w]).max() if len(y) >= n else 9
        ok(f"gapless {ext}", err < (1e-3 if ext == "flac" else 0.12), f"largest error at the join {err:.4f}, length {len(y) - n:+d} of a block of 256")
        ok(f"  events {ext}", [e[0] for e in ev] == ["loading", "playing", "advance", "ended"], str([e[0] for e in ev]))
    rng = np.random.default_rng(1)
    p, q = enc(rng.normal(0, 0.1, SR * 12), "p.flac"), enc(rng.normal(0, 0.1, SR * 12), "q.flac")
    y, _ = render([("volume", 1), ("crossfade", 3), ("play", "p", p, 0, 0, 1, 1), ("next", "q", q, 0, 1, 0)])
    rms = np.sqrt((y[: len(y) // SR * SR].reshape(-1, SR) ** 2).mean(1))
    ok("crossfade 3 s: shorter by it, equally loud all along", abs(len(y) - 21 * SR) <= 256 and np.ptp(rms[:20]) < 0.006, f"{len(y) / SR:.3f} s, loudness {rms[:20].min():.4f}…{rms[:20].max():.4f}")
    a = enc(x, "x.flac")
    y, _ = render([("volume", 1), ("play", "x", a, 10, 0, 1, 1)])
    ok("start from 10 s: to the sample", np.abs(y[:SR] - x[10 * SR : 11 * SR]).max() < 1e-3)
    y, _ = render([("volume", 1), ("play", "x", a, 0, -6, 1, 1)])
    ok("gain −6 dB", abs(np.abs(y[:SR]).max() / np.abs(x[:SR]).max() - 10 ** (-6 / 20)) < 0.01)
    tone = enc(0.1 * np.sin(2 * np.pi * 1000 * t[: SR * 11]), "t.flac")
    y, _ = render([("volume", 1), ("eq", 0, 0, 0, 0, 0, 6, 0, 0, 0, -6), ("play", "t", tone, 0, 0, 1, 1)])
    ok("EQ +6 dB at 1 kHz with the preamp −6: the tone as it was", abs(np.abs(y[SR : 2 * SR]).max() / 0.1 - 1) < 0.03, f"{np.abs(y[SR : 2 * SR]).max():.4f}")
    y, ev = render([("volume", 1), ("play", "x", a, 0, 0, 1, 1), ("next", "gone", tmp / "none.mp3", 0, 1, 1)])
    ok("the next one is broken: said, the current one plays to its end", ["nexterror", "gone"] in ev and ev[-1][0] == "ended" and len(y) >= n, str([e[0] for e in ev]))
    _, ev = render([("play", "gone", tmp / "none.mp3", 0, 0, 1, 1)])
    ok("a broken track", ["error", "gone"] in ev, str(ev))
    y, _ = render([("volume", 1), ("play", "x", a, 0, 0, 1.05, 1)])
    ok("rate 1.05", abs(len(y) / SR - 24 / 1.05) < 0.05, f"{len(y) / SR:.2f} s")
raise SystemExit(bad)
