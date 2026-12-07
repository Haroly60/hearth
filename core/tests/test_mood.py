"""«Спокойное» / «Энергичное»: energy from the audio, a wave inside one side of the library."""
import subprocess

import pytest

from hearth.db.models import Track
from hearth.library.scanner import scan
from hearth.recs import engine, mood

from .conftest import make_mp3


def tone(path, noisy: bool):
    """quiet low sine, or loud pulsing noise"""
    src = ("anoisesrc=d=3:a=0.8:c=white,tremolo=f=8:d=0.9" if noisy else "sine=f=180:d=3,volume=0.15")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", src, str(path)], check=True)


def test_noise_is_more_energetic_than_a_quiet_tone(tmp_path):
    tone(tmp_path / "a.wav", False)
    tone(tmp_path / "b.wav", True)
    calm, hot = mood.measure(tmp_path / "a.wav", 3), mood.measure(tmp_path / "b.wav", 3)
    assert all(c < h for c, h in zip(calm, hot, strict=True))
    (tmp_path / "x.wav").write_bytes(b"not audio")
    assert mood.measure(tmp_path / "x.wav", 3) is None


@pytest.fixture
def lib(app, tmp_path):
    for k in range(20):
        make_mp3(tmp_path / f"m/{k}.mp3", f"T{k}", f"Artist {k}", f"Album {k}", 300 + 20 * k, secs=1)
    scan(app, tmp_path / "m")
    with app.db.session() as s:
        rows = {t.title: (t.id, t.file_hash) for t in s.query(Track)}
    mood.write_json(mood._path(app), {"v": mood.VERSION, "files": {
        h: [-20 + int(n[1:]), 0.1 + int(n[1:]) / 100, 500 + 50 * int(n[1:])] for n, (_, h) in rows.items()}})
    return {i: int(n[1:]) for n, (i, _) in rows.items()}


@pytest.mark.parametrize(("name", "ok"), [("calm", lambda k: k < 8), ("energetic", lambda k: k > 11)])
def test_wave_stays_on_its_side(app, lib, name, ok):
    sess = engine.FlowSession(novelty=0.0, seed={"kind": "mood", "mood": name})
    for seed in range(4):
        got = engine.flow_batch(app, sess, n=5, seed=seed)
        assert got and all(ok(lib[i]) for i in got)


def test_small_side_does_not_run_dry(app, lib):
    heard = [i for i, k in sorted(lib.items(), key=lambda x: x[1]) if k < 8]
    sess = engine.FlowSession(novelty=0.3, seed={"kind": "mood", "mood": "calm"}, exclude=heard, recent=heard)
    got = engine.flow_batch(app, sess, n=5, seed=1)
    assert got and set(got) <= set(heard) and got[0] != heard[-1]


def test_analyze_measures_once(app, tmp_path):
    for k in range(3):
        make_mp3(tmp_path / f"m/{k}.mp3", f"T{k}", "A", "B", 300 + 50 * k, secs=1)
    scan(app, tmp_path / "m")
    assert mood.analyze(app) == 3 and mood.analyze(app) == 0
    assert len(mood.levels(app)) == 3
