"""Sped-up uploads (owner 2026-12-10): found by undoing the length's ratio and comparing with the store's preview."""

import subprocess
import wave
from pathlib import Path

import numpy as np
import pytest

from hearth.ingest import speedcheck
from hearth.ingest.canon import Canon
from hearth.ingest.scoring import AUTO, AudioEvidence, score
from hearth.ingest.sources.base import AudioCandidate

SR = 22050


def song(path: Path, seed: int, secs: float = 70.0) -> Path:
    """Notes with harmonics and drum-like noise: enough happens for the spectrum to tell places apart."""
    rng = np.random.default_rng(seed)
    out = np.zeros(int(secs * SR), np.float32)
    t = 0.0
    while t < secs - 0.5:
        n = int(rng.uniform(0.12, 0.4) * SR)
        f = 110 * 2 ** (rng.integers(0, 36) / 12)
        x = np.arange(n) / SR
        tone = sum(np.sin(2 * np.pi * f * k * x) / k for k in range(1, 6)) * np.exp(-3 * x)
        if rng.random() < 0.35:
            tone += rng.normal(0, 0.6, n) * np.exp(-25 * x)
        i = int(t * SR)
        out[i:i + n] += (0.25 * tone).astype(np.float32)[: len(out) - i]
        t += n / SR * rng.uniform(0.6, 1.0)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(SR)
        w.writeframes((np.clip(out, -1, 1) * 32000).astype(np.int16).tobytes())
    return path


def ff(src: Path, dst: Path, *args: str) -> Path:
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), *args, str(dst)], check=True)
    return dst


def ms(p: Path) -> int:
    from hearth.library.probe import probe
    return probe(p).duration_ms


@pytest.fixture(scope="module")
def audio(tmp_path_factory):
    d = tmp_path_factory.mktemp("speed")
    orig = song(d / "orig.wav", 1)
    return {
        "orig": orig,
        "preview": ff(orig, d / "preview.mp3", "-ss", "20", "-t", "30", "-b:a", "128k"),
        "copy": ff(orig, d / "copy.m4a", "-b:a", "160k"),
        "pitch": ff(orig, d / "pitch.m4a", "-af", f"asetrate={SR * 1.016},aresample={SR}", "-b:a", "160k"),
        "tempo": ff(orig, d / "tempo.m4a", "-af", "atempo=1.01", "-b:a", "160k"),
        "other": ff(song(d / "other.wav", 2), d / "other.m4a", "-af", "atempo=1.016", "-b:a", "160k"),
    }


def test_sped_up_with_the_pitch_is_found_with_its_rate(audio):
    sp = speedcheck.check(audio["preview"], audio["pitch"], ms(audio["pitch"]), 70000)
    assert sp is not None and sp.kind == "pitch" and abs(sp.rate - 1 / 1.016) < 0.0015 and sp.after > 0.9


def test_tempo_only_is_told_apart(audio):
    sp = speedcheck.check(audio["preview"], audio["tempo"], ms(audio["tempo"]), 70000)
    assert sp is not None and sp.kind == "tempo" and abs(sp.rate - 1 / 1.01) < 0.002


def test_an_honest_copy_and_another_song_are_left_alone(audio):
    # the copy: the store's length rounded the other way (+0.9 s) — the length alone would call it «faster»
    assert speedcheck.check(audio["preview"], audio["copy"], ms(audio["copy"]), 70900) is None
    assert speedcheck.check(audio["preview"], audio["other"], ms(audio["other"]), 70000) is None


def test_close_length_is_not_even_checked(audio):
    assert speedcheck.check(audio["preview"], audio["pitch"], 69600, 70000) is None


def _cand(**kw):
    return AudioCandidate(source="soundcloud", id="1", title="Song", artists=["Art"], duration_ms=121400, **kw)


def test_scores_a_fixed_copy_below_an_untouched_one_a_tempo_one_into_review():
    canon = Canon(title="Song", artists=["Art"], duration_ms=123000, explicit=True)
    plain = score(canon, _cand(), AudioEvidence(duration_ms=123400, fingerprint_sim=0.95))
    fixed = score(canon, _cand(official=True), AudioEvidence(duration_ms=121400, fingerprint_sim=0.5,
                  speed={"kind": "pitch", "rate": 0.984, "before": 0.43, "after": 0.98}))
    tempo = score(canon, _cand(), AudioEvidence(duration_ms=121400, fingerprint_sim=0.8,
                  speed={"kind": "tempo", "rate": 0.991, "before": 0.58, "after": 0.89}))
    assert plain.value > fixed.value >= AUTO  # the fast one still the recording: its fingerprint does not sink it
    assert any("ускорена на 1.6 % (вместе с тоном), играет с поправкой" in r for r in fixed.reasons)
    assert plain.value > tempo.value >= AUTO  # step 2: the pitch-kept kind is undone too (library/tempofix.py)
    assert any("тон сохранён" in r for r in tempo.reasons)


def test_a_tempo_fix_is_served_stretched_and_the_file_stays(app, audio):
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app
    from hearth.db.models import File, Track
    from hearth.ingest.pipeline import Ingest

    src = audio["tempo"]
    before = src.read_bytes()
    tid = Ingest(app, sources=[]).import_file(src, Canon(title="Song", artists=["Art"]), 1.0, play_tempo=1 / 1.01)
    with app.db.session() as s:
        t = s.get(Track, tid)
        f = s.get(File, t.file_hash)
        assert f.play_tempo == pytest.approx(1 / 1.01) and abs(t.duration_ms - 70000) < 300  # the heard length
        stored = app.cfg.lib_root / f.path_rel
    c = TestClient(create_app(app))
    info = next(x for x in c.get("/library/tracks").json() if x["id"] == tid)
    assert info["play_tempo"] == pytest.approx(1 / 1.01) and "-t0.9901" in info["file"]
    r = c.get(f"/stream/{tid}")
    assert r.status_code == 200 and r.headers["content-type"] == "audio/flac"
    out = app.cfg.cache_dir / "tempo" / "got.flac"
    out.write_bytes(r.content)
    assert abs(ms(out) - 70000) < 300  # stretched back to the original length
    assert stored.read_bytes() == src.read_bytes() == before  # the library file is untouched
