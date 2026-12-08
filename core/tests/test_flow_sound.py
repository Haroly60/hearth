"""2026-12-08: the sound in «Поток», skips by share, Last.fm, the check on the history."""

import subprocess
from collections import Counter

import httpx
import pytest
from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.db.models import PlayEvent, Track
from hearth.library.scanner import scan
from hearth.recs import engine, evaluate, lastfm, sound
from hearth.recs import graph as G
from tests.conftest import make_mp3


@pytest.fixture
def lib(app, tmp_path):
    for i in range(4):
        make_mp3(tmp_path / "src" / f"{i}.mp3", f"T{i}", f"A{i}", freq=300 + 100 * i)
    scan(app, tmp_path / "src")
    with app.db.session() as s:
        return app, {t.title: t.id for t in s.query(Track).all()}


def test_measure_tells_noise_from_a_tone(tmp_path):
    def make(name, src):
        p = tmp_path / name
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"{src}:d=4", str(p)], check=True)
        return sound.measure(p, 4)
    a, b, n = make("a.wav", "sine=frequency=300"), make("b.wav", "sine=frequency=320"), make("n.wav", "anoisesrc=a=0.5")

    def far(x, y):
        return sum((i - j) ** 2 for i, j in zip(x, y, strict=True))
    assert len(a) == 38 and far(a, b) < far(a, n)


def test_analyze_once_and_unmeasured_is_neutral(lib):
    app, ids = lib
    assert sound.analyze(app) == 4 and sound.analyze(app) == 0
    s = sound.Sound(app)  # four tracks: nothing to compare on
    assert s.pair(ids["T0"], ids["T1"]) == 0.0 and s.pair(None, ids["T1"]) == 0.0


def test_the_next_track_sounds_like_the_one_before(lib, monkeypatch):
    app, ids = lib

    class Fake:
        row: dict = {}

        def __init__(self, app):
            pass

        def pair(self, a, b):
            return 8.0 if (a, b) == (ids["T0"], ids["T2"]) else 0.0
    monkeypatch.setattr(sound, "Sound", Fake)
    sess = engine.FlowSession(novelty=0.0, recent=[ids["T0"]], exclude=[ids["T0"]], feedback=[{"track_id": ids["T0"], "event": "finish"}])
    assert all(engine.flow_batch(app, sess, 1, seed=k) == [ids["T2"]] for k in range(5))


def test_a_few_skips_of_a_favourite_are_not_tired_of_it():
    t = engine.Taste({}, {}, {}, {}, Counter(fav=4, bad=4), recent_plays=Counter(fav=71, bad=5))
    assert not t.tired_of("fav") and t.tired_of("bad") and t.skip_share("fav") < t.skip_share("bad")


def test_history_check(lib):
    app, ids = lib
    with app.db.session() as s:
        for i in range(8):
            good = i % 2 == 0
            s.add(PlayEvent(id=f"e{i}", user_id=app.user_id, device_id="d", track_id=ids[f"T{i % 4}"], started_at=1_000_000 + i * 60_000,
                            listened_ms=3000, duration_ms=3000, end_reason="finished" if good else "skipped", source="wave", context_id=None))
    rows = evaluate.replay(app)
    assert len(rows) == 7 and sum(r["good"] for r in rows) == 3  # the first one has nothing before it
    assert "now" in evaluate.report(app)


class Api:
    def get_json(self, url, params=None, **_):
        assert params["method"] == "track.getsimilar"
        return {"similartracks": {"track": [
            {"name": "New one", "match": 0.9, "artist": {"name": "Z"}}, {"name": "T1", "match": 1, "artist": {"name": "A1"}},
            {"name": "Other", "match": 0.5, "artist": {"name": "Y"}}]}}


class Deezer(engine.Graph):
    def __init__(self):
        self.api = Api()

    def get(self, path, **p):
        if "New one" in p.get("q", ""):
            return {"data": [{"id": 5, "title": "New one (Live)", "artist": {"name": "Z"}}, {"id": 6, "title": "New one", "artist": {"name": "Z"}, "duration": 100}]}
        return {"data": [{"id": 7, "title": "Other", "artist": {"name": "Somebody else"}}]}


def test_lastfm_songs_become_finds(lib):
    app, ids = lib
    with app.db.session() as s:
        taste = engine.load_taste(s, app.user_id)
    assert lastfm.candidates(app, [ids["T0"]], Deezer(), taste) == []  # not connected: nobody is asked
    app.cfg.lastfm_key = "0" * 32
    got = lastfm.candidates(app, [ids["T0"]], Deezer(), taste)
    assert [c["deezer_id"] for c in got] == [6]  # in the library, another version, another artist: left out
    assert G.load(app)["extra"]["a0"]["z"] > 0.8


def test_lastfm_connect(app, monkeypatch):
    c = TestClient(create_app(app, start_workers=False))
    assert c.put("/flow/lastfm", json={"key": "abc"}).status_code == 400
    answers = {"error": 10, "message": "Invalid API key"}
    monkeypatch.setattr(lastfm.httpx, "get", lambda *a, **k: httpx.Response(403 if "error" in answers else 200, json=answers))
    r = c.put("/flow/lastfm", json={"key": "a" * 32})
    assert r.status_code == 400 and "не принял" in r.json()["detail"] and not app.cfg.lastfm_key
    answers = {"artists": {}}
    assert c.put("/flow/lastfm", json={"key": " " + "A" * 32}).json() == {"on": True} and app.cfg.lastfm_key == "a" * 32
    assert c.get("/flow/lastfm").json() == {"on": True} and c.delete("/flow/lastfm").json() == {"on": False}
