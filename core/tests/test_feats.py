"""Handshakes (2026-12-23): features two deep, «related» believed only when both sides say so, tracks without a Deezer «top»."""

from hearth.recs import engine, feats
from hearth.recs import graph as G


def rel(aid, date, people, title=None):
    main = people[0]
    return {"id": aid, "title": title or f"r{aid}", "release_date": date, "contributors": [{"id": i, "name": n} for i, n in people],
            "genres": {"data": [{"name": "Rap/Hip Hop"}]},
            "tracks": {"data": [{"id": aid * 10, "title": title or f"t{aid}", "artist": {"name": main[1]}, "duration": 120}]}}


X, Y, Z, W = (1, "X"), (2, "Y"), (3, "Z"), (4, "W")
RELEASES = {
    1: [rel(11, "2026-02-01", [X, Y]), rel(12, "2026-01-01", [X]), rel(13, "2025-01-01", [X, *((50 + i, f"S{i}") for i in range(8))])],
    2: [rel(21, "2026-01-01", [Y, Z]), rel(11, "2026-02-01", [X, Y])],
}


class Fake(engine.Graph):
    hidden = frozenset()

    def __init__(self):
        self.asked = 0

    def releases(self, aid):
        self.asked += 1
        return [{"id": r["id"]} for r in RELEASES.get(aid, [])]

    def release(self, rid):
        return next((r for rs in RELEASES.values() for r in rs if r["id"] == rid), {"genres": {"data": [{"name": "Rock"}]}})

    def related(self, aid, limit=10):  # R lists X back, W does not
        return {1: [{"id": 5, "name": "R"}, {"id": 4, "name": "W"}], 5: [{"id": 1, "name": "X"}]}.get(aid, [])

    def top(self, aid, limit=5):
        return {4: [{"id": 401, "title": "w", "artist": {"name": "W"}, "album": {"id": 41}}],
                5: [{"id": 501, "title": "r", "artist": {"name": "R"}, "album": {"id": 51}, "duration": 100}]}.get(aid, [])

    def radio(self, aid):
        return [{"id": 402, "title": "w2", "artist": {"name": "W"}, "duration": 100}]


def taste(app):
    with app.db.session() as s:
        return engine.load_taste(s, app.user_id)


def test_two_handshakes_and_mutual_related(app):
    g = Fake()
    assert feats.update(app, g, {"x": (1, "X")}) == 2  # X and its partner Y
    sim = G.build(app, taste(app))
    assert sim.sim("x", "y") >= 0.7  # a song together
    assert 0.3 <= sim.sim("x", "z") < sim.sim("x", "y")  # through Y
    assert sim.sim("x", "s0") == 0  # nine names on a release: a compilation
    assert sim.sim("x", "r") > 0.8  # both list each other
    assert sim.sim("x", "w") < 0.15  # listed one way, another genre
    n = g.asked
    assert feats.update(app, g, {"x": (1, "X")}) == 0 and g.asked == n  # kept for two weeks


def test_new_tracks_without_a_top(app):
    g = Fake()
    G._save(app, {"artists": {"x": {"id": 1, "genre": None, "related": [], "at": 0}}, "extra": {}})
    feats.update(app, g, {"x": (1, "X")})
    got = {(c["artist"], c["title"]) for c in engine.centre_candidates(app, {"x": 1.0}, g, taste(app))}
    assert {("X", "t11"), ("X", "t12"), ("Y", "t21"), ("R", "r")} <= got
    assert not any(a == "W" for a, _ in got)


def test_no_answer_is_not_remembered(app):
    g = Fake()
    g.releases = lambda aid: None
    assert feats.update(app, g, {"x": (1, "X")}) == 0
    assert feats.load(app) == {}


def test_a_wave_by_an_artist_makes_room_in_the_cache(app, monkeypatch):
    """2026-12-23: the cache was full of the plain wave's finds, the wave by Clonnex got nothing new."""
    from hearth.db.ids import uuid7
    from hearth.db.models import Track
    from hearth.recs import cache

    feats.update(app, Fake(), {"x": (1, "X")})
    with app.db.session() as s:
        w = app.writer(s)
        for a in ("Y", "Stranger", "Queued"):
            w.create(Track, id=(i := uuid7()), user_id=app.user_id, title=a, artists_json=[a], preview=True, duration_ms=1000, file_hash=a)
            if a == "Queued":
                keep = {i}
        ids = {t.title: t.id for t in s.query(Track)}
    gone = []
    monkeypatch.setattr(cache, "_rows", lambda s, u: [(i, None, None, None) for i in ids.values()])
    monkeypatch.setattr(cache, "evict", lambda app, i: gone.append(i))
    engine.prune_offtopic(app, {"x": 1.0}, keep, 8, True)
    assert gone == [ids["Stranger"]]
