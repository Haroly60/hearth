"""«Поток» rework (2026-12-04): centre that drifts, 60/30/10 slots, caps, new only when it fits."""

from collections import Counter

import pytest

from hearth.db.ids import uuid7
from hearth.db.models import PlayEvent, Track
from hearth.db.ops import now_ms
from hearth.library.scanner import scan
from hearth.recs import engine
from hearth.recs import graph as G

from .conftest import make_mp3

# rap cluster A–B–C–D (a chain), rock cluster R–S, loners X, Y (no edges at all)
ARTISTS = {"A": "rusrap", "B": "rusrap", "C": "rusrap", "D": "rusrap", "R": "rock", "S": "rock",
           "X": "jazz", "Y": "ambient"}
EDGES = [("a", "b", 0.9), ("b", "c", 0.8), ("c", "d", 0.8), ("r", "s", 0.9), ("d", "r", 0.3)]


@pytest.fixture
def flib(app, tmp_path):
    k = 0
    for a in ARTISTS:
        for i in range(4):
            make_mp3(tmp_path / f"m/{k}.mp3", f"{a}{i}", a, f"{a} album {i % 2}", 300 + 20 * k, secs=1)
            k += 1
    scan(app, tmp_path / "m")
    with app.db.session() as s:
        w = app.writer(s)
        ids = {}
        for t in s.query(Track):
            ids[t.title] = t.id
            w.update(t, genre=ARTISTS[t.title[0]])
    G._save(app, {"artists": {}, "extra": {a: {b: wt} for a, b, wt in EDGES}})
    return ids


def fb(ids, *pairs):
    return [{"track_id": ids[t], "event": e} for t, e in pairs]


def artists(ids, got):
    names = {v: k for k, v in ids.items()}
    return [names[i][0] for i in got]


def test_passive_listening_caps_an_artist_and_stays_near(app, flib):
    # everything by A was let play: the old wave then played A only
    sess = engine.FlowSession(novelty=0.0, feedback=fb(flib, ("A0", "finish"), ("A1", "finish"), ("A2", "finish")),
                              exclude=[flib["A0"], flib["A1"], flib["A2"]])
    for seed in range(5):
        got = artists(flib, engine.flow_batch(app, sess, n=10, seed=seed))
        assert Counter(got)["A"] <= 2
        assert all(x != y for x, y in zip(got, got[1:], strict=False))
        assert not {"X", "Y"} & set(got)  # unrelated loners never come in
        assert set(got) & {"B", "C"}  # it stays around the centre


def test_skips_push_away_from_the_artist(app, flib):
    sess = engine.FlowSession(novelty=0.0, feedback=fb(flib, ("B0", "finish"), ("A0", "skip"), ("A1", "skip")))
    for seed in range(5):
        assert "A" not in artists(flib, engine.flow_batch(app, sess, n=5, seed=seed))


def test_wave_by_artist_allows_up_to_four_in_ten(app, flib):
    sess = engine.FlowSession(novelty=0.0, seed={"kind": "artist", "name": "C"})
    for seed in range(5):
        got = artists(flib, engine.flow_batch(app, sess, n=10, seed=seed))
        assert 2 <= Counter(got)["C"] <= 4


def test_new_tracks_only_when_they_fit(app, flib):
    with app.db.session() as s:
        w = app.writer(s)
        w.update(s.get(Track, flib["B3"]), preview=True)  # a «new» track next to A
        w.update(s.get(Track, flib["Y3"]), preview=True)  # a «new» track out of nowhere
    sess = engine.FlowSession(novelty=1.0, feedback=fb(flib, ("A0", "finish"), ("A1", "like")))
    seen = set()
    for seed in range(8):
        seen |= set(engine.flow_batch(app, sess, n=5, seed=seed))
    assert flib["B3"] in seen and flib["Y3"] not in seen


def test_start_spreads_over_the_library(app, flib):
    got = artists(flib, engine.flow_batch(app, engine.FlowSession(novelty=0.0), n=5, seed=1))
    assert len(got) == 5 and len(set(got)) >= 4


def test_wave_finishes_do_not_feed_long_term_taste(app, flib):
    with app.db.session() as s:
        w = app.writer(s)
        now = now_ms()
        for k, (t, src) in enumerate((("R0", "wave"), ("S0", "library"))):
            w.create(PlayEvent, id=uuid7(), user_id=app.user_id, device_id=app.identity.device_id,
                     track_id=flib[t], started_at=now - 3_600_000 * (k + 1), listened_ms=1000, duration_ms=1000,
                     end_reason="finished", source=src)
        taste = engine.load_taste(s, app.user_id)
    assert flib["R0"] not in taste.track_aff and flib["S0"] in taste.track_aff


def test_only_artist_wave_has_nobody_else(app, flib):
    # «Только он» (2026-12-05): only tracks crediting the artist, a song once, no other artist even after skips
    sess = engine.FlowSession(novelty=0.0, seed={"kind": "artist", "name": "A", "only": True},
                              feedback=fb(flib, ("A0", "skip")))
    got = engine.flow_batch(app, sess, n=10, seed=1)
    assert got and set(artists(flib, got)) == {"A"}
    assert len(got) == len(set(got)) <= 4
    assert engine.only_key(sess.seed) == "a" and sess.centre == {"a": 1.0}
    assert engine.only_key({"kind": "artist", "name": "A"}) is None


def test_listen_album_tracks_are_not_owned_albums(app, flib):
    from hearth.api.listen import _owned_albums
    from hearth.library.dedup import album_key

    with app.db.session() as s:
        owned = _owned_albums(s, app.user_id)
        assert (album_key("A album 0"), "a") in owned
        w = app.writer(s)
        for t in s.query(Track).filter(Track.title.in_(["B0", "B2"])):  # album «B album 0» heard via the cache
            w.update(t, preview=True)
    with app.db.session() as s:
        assert (album_key("B album 0"), "b") not in _owned_albums(s, app.user_id)


def test_only_familiar_never_plays_new_even_when_the_library_runs_out(app, flib):
    """Owner 2026-12-05: a friend with a small library set «100 % знакомое» and still got new tracks — the familiar
    ones ran out and the portion was topped up with new ones. Now heard library tracks come back instead."""
    with app.db.session() as s:
        w = app.writer(s)
        for name in ("B3", "Y3", "R3"):
            w.update(s.get(Track, flib[name]), preview=True)
    new = {flib[n] for n in ("B3", "Y3", "R3")}
    lib = [i for n, i in flib.items() if i not in new]
    for seed in range(6):  # nearly the whole library already heard in this session
        sess = engine.FlowSession(novelty=0.0, exclude=lib[:-2], recent=lib[-15:])
        got = engine.flow_batch(app, sess, n=5, seed=seed)
        assert got and not set(got) & new
        assert not set(got) & set(lib[-15:])  # the last heard ones do not come straight back
    # with some novelty the new ones may fill in as before
    sess = engine.FlowSession(novelty=0.5, exclude=lib[:-2])
    assert any(set(engine.flow_batch(app, sess, n=5, seed=k)) & new for k in range(6))


def test_new_releases_redone_when_the_library_grew():
    import time

    from hearth.api.listen import NEW_V, _new_stale

    now = time.time()
    assert _new_stale({}, 0)
    assert _new_stale({"at": now - 900, "items": [], "lib": 0, "v": NEW_V}, 40)  # made on an empty library
    assert not _new_stale({"at": now - 60, "items": [], "lib": 0, "v": NEW_V}, 40)  # not more often than every 10 min
    assert not _new_stale({"at": now - 900, "items": [], "lib": 400, "v": NEW_V}, 404)  # small growth: wait for the day
    assert _new_stale({"at": now - 900, "items": [], "lib": 952, "v": NEW_V}, 965)  # tracks came by sync after the list
    assert _new_stale({"at": now - 60, "items": [], "lib": 400}, 400)  # made the old way
    assert _new_stale({"at": now - 90_000, "items": [], "lib": 400, "v": NEW_V}, 400)


def test_the_slider_is_the_share_of_new(app, flib):
    """2026-12-08: at «100 % новое» the first portion had one new track at most, later ones a third."""
    from hearth.metadata.normalize import artist_sim, mixed_script

    with app.db.session() as s:
        w = app.writer(s)
        for k in ("A2", "B2", "C2", "B3", "C3"):
            if k in flib:
                w.update(s.get(Track, flib[k]), preview=True)
        new = {t.id for t in s.query(Track).filter(Track.preview.is_(True))}
    one = engine.flow_batch(app, engine.FlowSession(novelty=1.0), n=3, seed=1)
    assert len(set(one) & new) >= 2  # nothing played yet
    assert not any(set(engine.flow_batch(app, engine.FlowSession(novelty=0.0), n=5, seed=k)) & new for k in range(5))
    assert artist_sim("Скриптонит", "Cкриптoнит") == 1 and mixed_script("Cкриптoнит")  # Latin C and o
    assert not mixed_script("Скриптонит feat. Andy Panda")


def test_a_growing_list_is_asked_again_and_the_old_one_serves_when_offline(app):
    """2026-12-08, Windows: POLUGHOUL «Имя» was not in «Новые релизы» — the artist's list was cached for 30 days."""
    import httpx

    from hearth.db.models import HttpCache
    from hearth.metadata.http import ApiClient

    answers = [{"data": [1]}, {"data": [1, 2]}, {"error": {"code": 4}}]
    api = ApiClient(app.db, "t")

    def handle(_):
        if not answers:
            raise httpx.ConnectError("offline")
        return httpx.Response(200, json=answers.pop(0))

    api.http = httpx.Client(transport=httpx.MockTransport(handle))
    url, hour = "https://example.test/albums", 3600_000

    def age(h):
        with app.db.session() as s:
            s.get(HttpCache, url).fetched_at -= h * hour

    assert api.get_json(url, max_age_ms=5 * hour) == {"data": [1]}
    assert api.get_json(url, max_age_ms=5 * hour) == {"data": [1]}  # young: from the cache
    age(6)
    assert api.get_json(url) == {"data": [1]}  # others keep the long cache
    assert api.get_json(url, max_age_ms=5 * hour) == {"data": [1, 2]}
    age(6)
    assert api.get_json(url, max_age_ms=5 * hour) == {"data": [1, 2]}  # «quota»: the old list


def test_skits_are_left_out_when_asked(app, flib):
    # owner 2026-12-17/18: skits / intros in «Поток»; a long «outro» and a short song stay
    skits = {flib["B1"]: ("Алло! (Скит)", 43_000), flib["C2"]: ("MASS (Intro)", 83_000)}
    kept = {flib["R0"]: ("рядом (Outro)", 119_000), flib["S0"]: ("Track 2", 50_000)}
    with app.db.session() as s:
        w = app.writer(s)
        for t in s.query(Track):  # the fixture's files are 1 s long
            title, ms = {**skits, **kept}.get(t.id, (t.title, 200_000))
            w.update(t, title=title, duration_ms=ms)
    got = set()
    for seed in range(8):
        got |= set(engine.flow_batch(app, engine.FlowSession(novelty=0.0, skip_skits=True), n=10, seed=seed))
    assert got and not got & set(skits) and set(kept) <= got
    off = set()
    for seed in range(8):
        off |= set(engine.flow_batch(app, engine.FlowSession(novelty=0.0), n=10, seed=seed))
    assert off & set(skits)  # the setting off: they play as before


def test_a_wave_by_an_artist_opens_with_them(app, flib):
    # owner 2026-12-20: five tracks and none by the artist the wave was turned on by
    sess = engine.FlowSession(novelty=0.0, seed={"kind": "artist", "name": "C"})
    assert all(artists(flib, engine.flow_batch(app, sess, n=5, seed=k))[0] == "C" for k in range(8))
    # nothing here goes with them and finds are on their way: one at a time, theirs first, then the others — never silence
    done = []
    for k in range(8):
        sess.recent = sess.exclude = list(done)
        done += engine.flow_batch(app, sess, n=5, seed=k)
    assert sess.share > 0 and len(done) >= 8 and set(artists(flib, done)) > {"C"}


def test_a_wave_by_an_artist_who_is_not_here_waits_for_their_tracks(app, flib):
    for seed in ({"kind": "artist", "name": "Radiohead"}, {"kind": "artist", "name": "Radiohead", "only": True}):
        ids = engine.flow_batch(app, engine.FlowSession(novelty=0.0, seed=seed), n=5, seed=1)
        assert ids == [] and engine.needs_tracks(seed, ids) == "radiohead"
    assert engine.needs_tracks({"kind": "artist", "name": "C"}, ["x"]) is None
    # a find came into the cache: it plays, also at «100 % знакомое»
    with app.db.session() as s:
        t = s.get(Track, flib["Y0"])
        t.artists_json, t.preview = ["Radiohead"], True
        s.commit()
    for only in (False, True):
        sess = engine.FlowSession(novelty=0.0, seed={"kind": "artist", "name": "Radiohead", "only": only})
        assert engine.flow_batch(app, sess, n=5, seed=1)[0] == flib["Y0"]
    # it has played, nothing of theirs for ten tracks: the wave does not end because of that
    sess.seed["only"], sess.exclude, sess.recent = False, [flib["Y0"]], [flib[f"{a}{i}"] for a in "AB" for i in range(4)]
    assert engine.flow_batch(app, sess, n=5, seed=1)


def test_the_first_track_of_a_wave_goes_before_the_buffer(app, flib, monkeypatch):
    from hearth.db.models import IngestItem
    from hearth.ingest.worker import IngestWorker

    def c(i, who):
        return {"deezer_id": i, "title": f"T{i}", "artist": who, "album": None, "duration_ms": 1000, "isrc": None}

    monkeypatch.setattr(engine, "candidates", lambda *a, **k: [c(i, "Buffer") for i in range(5)])
    monkeypatch.setattr(engine, "only_candidates", lambda *a, **k: [c(100 + i, "Radiohead") for i in range(9)])
    engine.fill_buffer(app)
    assert engine.fill_buffer(app, only="radiohead", urgent=True) == 3
    assert engine.fill_buffer(app, only="radiohead", urgent=True) == 0  # asked every 2.5 s: three are on their way
    nxt = IngestWorker(app, lambda e: None)._next("main")
    with app.db.session() as s:
        assert s.get(IngestItem, nxt).canon_json["artists"] == ["Radiohead"]



def test_the_plain_wave_goes_in_different_directions(app, tmp_path):
    """2026-12-24: CUPSIZE, 17 SEVENTEEN and their song together, then two of GONE.Fludd in a few tracks."""
    k = 0
    for a in ("Cup", "Sev", "Moll", "Friend", *(f"Z{i}" for i in range(9))):
        for i in range(5):
            make_mp3(tmp_path / f"m/{k}.mp3", f"{a} {i}", f"{a}, Sev" if a == "Cup" and i > 2 else a, f"{a} {i}", 300 + 15 * k, secs=1)
            k += 1
    scan(app, tmp_path / "m")
    circle = {"cup", "sev", "moll", "friend"}
    G._save(app, {"artists": {}, "extra": {a: {b: 0.9 for b in circle - {a}} for a in circle}})
    with app.db.session() as s:
        by = {t.id: [x.lower() for x in t.artists_json] for t in s.query(Track)}
        cup = next(t.id for t in s.query(Track) if t.title == "Cup 0")
    for seed in range(8):
        log = [cup]
        while len(log) < 9:
            log += engine.flow_batch(app, engine.FlowSession(novelty=0.0, exclude=log, recent=log[-10:],
                                                             feedback=[{"track_id": t, "event": "finish"} for t in log]), n=4, seed=seed)
        heard = [a for t in log[:9] for a in by[t]]
        assert len(heard) == len(set(heard)), heard  # nobody twice, a guest neither


def test_a_find_heard_on_the_other_device_does_not_come_again(app, flib):
    """2026-12-24: two songs by Kizaru from before 0009 are on both devices; heard on the PC, they came on the laptop for weeks."""
    from hearth.db.models import PlayEvent

    with app.db.session() as s:
        w = app.writer(s)
        for k in ("B0", "C0"):
            w.update(s.get(Track, flib[k]), preview=True)
        w.create(PlayEvent, id="other", user_id=app.user_id, device_id="pc", track_id=flib["B0"], started_at=1, listened_ms=3000,
                 duration_ms=60_000, end_reason="skipped", source="wave", context_id=None)
    got = {t for k in range(12) for t in engine.flow_batch(app, engine.FlowSession(novelty=1.0), n=5, seed=k)}
    assert flib["C0"] in got and flib["B0"] not in got


def test_finds_take_turns(app, flib):
    """Queued and not reached, a find came first in every next wave."""
    from hearth.recs import cache

    with app.db.session() as s:
        for k in ("B0", "C0", "B1", "C1"):
            t = s.get(Track, flib[k])
            app.writer(s).update(t, preview=True)
            cache.register(s, t, 1)
    for _ in range(4):
        cache.offered(app, [flib["B0"], flib["C0"]])
    n = Counter(t for k in range(30) for t in engine.flow_batch(app, engine.FlowSession(novelty=1.0), n=2, seed=k))
    assert n[flib["B1"]] + n[flib["C1"]] > 3 * (n[flib["B0"]] + n[flib["C0"]])
