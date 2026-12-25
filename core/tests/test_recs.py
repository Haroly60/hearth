from hearth.db.ids import uuid7
from hearth.db.models import IngestItem, PlayEvent, Track
from hearth.db.ops import now_ms
from hearth.ingest.canon import Canon
from hearth.library.scanner import scan
from hearth.recs import engine

from .conftest import make_mp3


class FakeGraph(engine.Graph):
    """Deezer: A is related to B; C stands alone. New tracks: N1 (by related D), N2 (by disliked E)."""

    def __init__(self):
        pass

    def artist_ids(self, taste):
        return {"a": 1, "b": 2, "c": 3}

    def related(self, artist_id, limit=10):
        return {1: [{"id": 2, "name": "B"}, {"id": 4, "name": "D"}, {"id": 5, "name": "E"}]}.get(artist_id, [])

    def top(self, artist_id, limit=5):
        return {4: [{"id": 901, "title": "N1", "artist": {"name": "D"}, "duration": 200, "isrc": "NEW1"}],
                5: [{"id": 902, "title": "N2", "artist": {"name": "E"}, "duration": 200}],
                2: [{"id": 903, "title": "B1", "artist": {"name": "B"}, "duration": 3}]}.get(artist_id, [])

    def radio(self, artist_id):
        return []

    def playlists_with(self, artist, title, limit=4):
        return []


def lib(app, tmp_path):
    specs = [("A1", "A"), ("A2", "A"), ("A3", "A"), ("B1", "B"), ("B2", "B"), ("C1", "C"), ("C2", "C"), ("E1", "E")]
    for i, (t, a) in enumerate(specs):
        make_mp3(tmp_path / f"m/{i}.mp3", t, a, f"{a} album", 300 + 40 * i)
    scan(app, tmp_path / "m")
    with app.db.session() as s:
        ids = {t.title: t.id for t in s.query(Track)}
        w = app.writer(s)
        now = now_ms()
        for t, n in (("A1", 4), ("A2", 3), ("B1", 2)):  # A loved, B liked a bit
            for k in range(n):
                w.create(PlayEvent, id=uuid7(), user_id=app.user_id, device_id=app.identity.device_id,
                         track_id=ids[t], started_at=now - (k + 3) * 86_400_000, listened_ms=3000, duration_ms=3000,
                         end_reason="finished", source="library")
        for k in range(3):  # E gets skipped early, again and again
            w.create(PlayEvent, id=uuid7(), user_id=app.user_id, device_id=app.identity.device_id,
                     track_id=ids["E1"], started_at=now - (k + 3) * 86_400_000, listened_ms=2000, duration_ms=3000,
                     end_reason="skipped", source="library")
    return ids


def test_candidates_skip_owned_and_disliked(app, tmp_path):
    lib(app, tmp_path)
    c = engine.candidates(app, refresh=True, graph=FakeGraph())
    titles = [x["title"] for x in c]
    assert "N1" in titles  # related artist's top track
    assert "B1" not in titles  # already in the library
    assert "N2" not in titles  # E is skipped early all the time


def test_react_moves_into_library_or_drops(app, tmp_path):
    ids = lib(app, tmp_path)
    with app.db.session() as s:
        w = app.writer(s)
        for t in ("C1", "C2"):
            w.update(s.get(Track, ids[t]), preview=True)
    assert engine.react(app, ids["C1"], "finish") == "heard"  # finishing is not a decision to keep it
    with app.db.session() as s:
        assert s.get(Track, ids["C1"]).preview
    assert engine.react(app, ids["C1"], "add") == "added"
    # C2 is a synced (pre-0009) buffer track: another device may have kept it → never deleted automatically
    assert engine.react(app, ids["C2"], "skip") == "skipped"
    assert engine.react(app, ids["A1"], "skip") == "noop"  # library tracks are never dropped by «Поток»
    with app.db.session() as s:
        assert not s.get(Track, ids["C1"]).preview and not s.get(Track, ids["C2"]).deleted
    assert ids["C2"] not in engine.flow_batch(app, engine.FlowSession(novelty=1.0), n=5)  # heard: not again


def test_fill_buffer_queues_flow_ingest_once(app, tmp_path):
    lib(app, tmp_path)
    g = FakeGraph()
    engine.candidates(app, refresh=True, graph=g)
    assert engine.fill_buffer(app, graph=g) == 1  # only one usable candidate (N1)
    assert engine.fill_buffer(app, graph=g) == 0  # already tried
    with app.db.session() as s:
        [it] = s.query(IngestItem).all()
        assert it.origin == "flow" and it.canon_json["deezer_id"] == "901"


def test_flow_ingest_lands_in_buffer(app, tmp_path):
    from hearth.ingest.pipeline import Ingest

    p = make_mp3(tmp_path / "x/new.mp3", "Fresh", "D", "", 500)
    tid = Ingest(app, sources=[]).import_file(p, Canon(title="Fresh", artists=["D"]), 0.9, preview=True)
    with app.db.session() as s:
        assert s.get(Track, tid).preview
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app

    c = TestClient(create_app(app, start_workers=False))
    assert tid not in {t["id"] for t in c.get("/library/tracks").json()}
    assert c.get("/flow/status").json()["buffer"] == 1


def _cached(app, tmp_path, name, dur=500):
    from hearth.ingest.pipeline import Ingest

    p = make_mp3(tmp_path / f"x/{name}.mp3", name, "D", "D album", dur)
    return Ingest(app, sources=[]).import_file(p, Canon(title=name, artists=["D"], album="D album"), 0.9, preview=True)


def test_flow_cache_is_local_until_added(app, tmp_path):
    """Cache tracks: file outside the library, no op-log; a like publishes everything and moves the file."""
    from pathlib import Path

    from hearth.db.models import Album, File, FlowHistory, OpLog

    with app.db.session() as s:
        ops0 = s.query(OpLog).count()
    tid = _cached(app, tmp_path, "Fresh")
    with app.db.session() as s:
        t = s.get(Track, tid)
        f = s.get(File, t.file_hash)
        assert t.preview and Path(f.path_rel).is_absolute() and Path(f.path_rel).exists()
        assert app.cfg.flow_cache_dir in Path(f.path_rel).parents
        assert s.query(OpLog).count() == ops0  # nothing for sync
    assert engine.react(app, tid, "finish") == "heard"
    with app.db.session() as s:
        assert s.query(OpLog).count() == ops0
        [h] = s.query(FlowHistory).all()
        assert h.title == "Fresh" and h.track_id == tid
    # a heard find is not offered again
    assert tid not in engine.flow_batch(app, engine.FlowSession(novelty=1.0), n=5)
    assert engine.react(app, tid, "like") == "added"
    with app.db.session() as s:
        t = s.get(Track, tid)
        f = s.get(File, t.file_hash)
        assert not t.preview and not Path(f.path_rel).is_absolute() and (app.cfg.lib_root / f.path_rel).exists()
        logged = {o.entity for o in s.query(OpLog).filter(OpLog.entity_id.in_([tid, f.sha256_audio, t.album_id]))}
        assert logged == {"tracks", "files", "albums"}
        assert not s.get(Album, t.album_id).deleted


def test_flow_cache_limits_and_skip(app, tmp_path, monkeypatch):
    from hearth.db.models import File, FlowHistory
    from hearth.recs import cache

    a = _cached(app, tmp_path, "One", 400)
    b = _cached(app, tmp_path, "Two", 600)
    c = _cached(app, tmp_path, "Three", 800)
    with app.db.session() as s:
        paths = {t: s.get(File, s.get(Track, t).file_hash).path_rel for t in (a, b, c)}
    from pathlib import Path

    assert engine.react(app, a, "skip") == "skipped" and Path(paths[a]).exists()  # ⏮ brings it back (owner 2026-12-25)
    assert a not in engine.flow_batch(app, engine.FlowSession(novelty=1.0), n=5)  # the wave does not
    monkeypatch.setattr(cache, "KEEP_SKIPPED", 0)
    cache.drop_skipped(app)
    assert not Path(paths[a]).exists()
    engine.react(app, b, "played")
    app.cfg.flow_cache_tracks = 1
    assert cache.enforce(app) == 1  # over the count limit: the heard one goes first
    with app.db.session() as s:
        assert s.get(Track, b) is None and s.get(Track, c) is not None
        assert s.query(FlowHistory).count() == 2  # history keeps metadata of both heard tracks
    assert [h["state"] for h in cache.history(app)] == ["gone", "gone"]
    assert cache.enforce(app, keep={c}) == 0


def test_the_queue_of_the_player_is_not_evicted(app, tmp_path, monkeypatch):
    """Owner 2026-12-25: a find on pause, Hearth started again, its wave switched off — ▶ played the next one: the file was gone."""
    import json

    from hearth.recs import cache

    a, b = _cached(app, tmp_path, "One", 400), _cached(app, tmp_path, "Two", 600)
    engine.react(app, a, "skip")
    app.cfg.flow_cache_tracks = 0
    monkeypatch.setattr(cache, "KEEP_SKIPPED", 0)
    store = app.cfg.data_dir / "player.json"
    store.write_text(json.dumps({"hearth.player.v1": json.dumps({"queue": [a, b]})}), encoding="utf-8")
    cache.drop_skipped(app)
    assert cache.enforce(app) == 0
    store.write_text(json.dumps({"hearth.player.v1": json.dumps({"queue": [b]})}), encoding="utf-8")
    assert cache.enforce(app) == 1
    store.write_text("{", encoding="utf-8")  # broken: as if there were none
    assert cache.enforce(app) == 1


def test_flow_portion_is_kept_until_the_next_request(app, tmp_path):
    """Windows 2026-12-04: a portion handed to the player was not in `keep` yet, the cache limits dropped its
    tracks, and the player stopped on a 404. The portion is protected the moment it is returned."""
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app
    from hearth.recs import cache

    tids = [_cached(app, tmp_path, n, 400) for n in ("P1", "P2", "P3")]
    a = create_app(app, start_workers=False)
    c = TestClient(a)
    got = [t["id"] for t in c.post("/flow/next", json={"novelty": 1.0, "n": 3}).json()["tracks"]]
    assert set(got) & set(tids)
    app.cfg.flow_cache_tracks = 0  # e.g. the refill went over the limits
    cache.enforce(app, a.state.flow.keep)
    with app.db.session() as s:
        assert all(s.get(Track, t) is not None for t in got)
