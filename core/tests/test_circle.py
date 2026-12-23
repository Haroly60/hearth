"""A wave «by» somebody is about their circle, not about what the user loves (owner 2026-12-23, by Clonnex)."""

import pytest

from hearth.db.ids import uuid7
from hearth.db.models import PlayEvent, Track
from hearth.db.ops import now_ms
from hearth.recs import engine, feats
from hearth.recs import graph as G

SEED = {"kind": "artist", "name": "Own"}
PARTNERS = ["P1", "P2", "P3", "P4", "P5", "P6"]


@pytest.fixture
def ids(app):
    """4 songs of the artist, 1–2 finds of each partner (another genre tag), 30 loved songs always played next to them."""
    out = {}
    with app.db.session() as s:
        w = app.writer(s)
        def add(a, k, genre, preview):
            w.create(Track, id=(i := uuid7()), user_id=app.user_id, title=f"{a} {k}", artists_json=[a], genre=genre, preview=preview,
                     duration_ms=120_000, file_hash=f"{a}{k}")
            out[f"{a} {k}"] = i
        for k in range(4):
            add("Own", k, "rap", False)
        for p in PARTNERS:
            add(p, 0, "rock", True)
            add(p, 1, "rock", True)
        for k in range(30):
            add("Loved", k, "rap", False)
        for k in range(20):
            for n, a in enumerate(("Own", "Loved")):
                w.create(PlayEvent, id=uuid7(), user_id=app.user_id, track_id=out[f"{a} {k % 4}"], started_at=now_ms() - 40 * 86_400_000 + (2 * k + n) * 130_000,
                         listened_ms=120_000, duration_ms=120_000, end_reason="finished", source="library", device_id=app.identity.device_id)
    rec = {"id": 1, "name": "Own", "at": now_ms(), "n": feats.OWN, "genre": "Rap/Hip Hop", "tracks": [], "kin": [],
           "with": {p.lower(): [1, 10 + i, p] for i, p in enumerate(PARTNERS)}}
    feats._save(app, {"own": rec})
    G._save(app, {"artists": {"own": {"id": 1, "genre": None, "related": [], "at": now_ms()}}, "extra": {}})
    return out


def play(app, ids, novelty, n=12, must=False, k=0):
    names = {v: key.split()[0] for key, v in ids.items()}
    done: list[str] = []
    for step in range(n):
        sess = engine.FlowSession(novelty=novelty, seed=SEED, exclude=done, recent=done[-10:], must=must,
                                  feedback=[{"track_id": t, "event": "finish"} for t in done])
        got = engine.flow_batch(app, sess, 1, seed=100 * k + step)
        if not got:
            break
        done += got
    return [names[t] for t in done], sess


def test_the_circle_and_not_the_loved_ones(app, ids):
    assert G.build(app, engine.load_taste(app.db.session().__enter__(), app.user_id)).sim("own", "loved") > 0.3  # by habit
    for k in range(4):
        got, _ = play(app, ids, 0.3, k=k)
        assert "Loved" not in got and got[0] == "Own"
        for i, a in enumerate(got):
            assert a == "Own" or a not in got[max(0, i - 7):i]
        assert len(set(got)) >= 6


def test_it_waits_for_finds_and_goes_outside_only_when_the_music_would_stop(app, ids):
    with app.db.session() as s:
        for t in s.query(Track).filter(Track.preview.is_(True)):
            app.writer(s).update(t, deleted=True)
    got, sess = play(app, ids, 0.3)
    assert got == ["Own", "Own"] and sess.waiting  # not all of theirs at once
    got, sess = play(app, ids, 0.3, must=True)
    assert got[:4] == ["Own"] * 4 and got[4] == "Loved" and "P1" not in got  # theirs first, then anything
    # «100 % знакомое»: nothing is being downloaded, so nothing is waited for
    got, _ = play(app, ids, 0.0)
    assert "Own" in got and "Loved" in got


def test_what_another_wave_queued_does_not_come_first(app, monkeypatch):
    from hearth.db.models import IngestItem
    from hearth.ingest.canon import Canon
    from hearth.ingest.pipeline import new_item

    def queue(dz, **kw):
        new_item(app, f"q{dz}", origin="flow", canon=Canon(title=f"q{dz}", artists=["A"], duration_ms=1000, deezer_id=str(dz), source="deezer"), **kw)

    queue(1)
    queue(2)
    queue(3, asked_at=now_ms())  # somebody waits for it
    pool = [{"deezer_id": d, "title": f"q{d}", "artist": "A", "duration_ms": 1000} for d in (2, 4)]
    monkeypatch.setattr(engine, "centre_candidates", lambda *a, **kw: pool)
    engine.fill_buffer(app, centre={"a": 1.0}, seeded=True)
    with app.db.session() as s:
        assert {i.query[:2] for i in s.query(IngestItem)} >= {"q2", "q3"} and "q1" not in {i.query for i in s.query(IngestItem)}
        assert {(i.canon_json or {})["deezer_id"] for i in s.query(IngestItem)} == {"2", "3", "4"}
