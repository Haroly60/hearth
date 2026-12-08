"""2026-12-08: joint albums, songs taken out of their album into a single, new releases without an answer."""

import json
import time

import httpx
import pytest

from hearth.api import listen
from hearth.db.models import Album, HttpCache, Track
from hearth.db.ops import now_ms
from hearth.library.regroup import back_to_albums
from hearth.library.scanner import scan
from hearth.metadata.http import ApiClient
from hearth.metadata.matcher import Candidate, Matcher
from tests.conftest import make_mp3


@pytest.fixture
def album(app, tmp_path):
    src = tmp_path / "src"
    for i, t in enumerate(["One", "Two", "Photos"], 1):
        make_mp3(src / f"{i}.mp3", t, "D", "nwb+", freq=300 + 90 * i, track=i)
    scan(app, src)
    return app


def track(s, title):
    return s.query(Track).filter(Track.title == title, Track.deleted.is_(False)).one()


def test_a_match_to_the_single_leaves_the_song_in_its_album(album):
    app = album
    c = Candidate(source="deezer", source_id="7", title="Photos", artists=["D"], album="Photos", duration_ms=3000)
    with app.db.session() as s:
        t = track(s, "Photos")
        Matcher(app).apply_candidate(s, app.writer(s), t, c, 0.95, {})
        assert (s.get(Album, t.album_id).title, t.track_no, t.deezer_id) == ("nwb+", 3, 7)
        c.album = "Big album"  # a real album of the song still wins
        Matcher(app).apply_candidate(s, app.writer(s), t, c, 0.95, {})
        assert s.get(Album, t.album_id).title == "Big album"


def test_songs_already_taken_out_come_back(album):
    app = album
    with app.db.session() as s:
        w = app.writer(s)
        t = track(s, "Photos")
        one = w.create(Album, id="single", user_id=app.user_id, title="Photos", artists_json=["D"], year=2022)
        w.update(t, album_id=one.id, track_no=1, match_status="auto")
    assert back_to_albums(app) == 1 and back_to_albums(app) == 0
    with app.db.session() as s:
        t = track(s, "Photos")
        assert (s.get(Album, t.album_id).title, t.track_no) == ("nwb+", 3) and s.get(Album, "single").deleted


def test_a_joint_album_is_owned_by_both(album):
    app = album
    with app.db.session() as s:
        w = app.writer(s)
        for t in s.query(Track).all():
            w.update(t, artists_json=["D", "Lx"] if t.title != "Two" else ["D", "Lx", "Guest"])
        s.flush()
        owned = listen._owned_albums(s, app.user_id)
    k = listen.album_key("nwb+")
    assert owned[(k, "d")] == owned[(k, "lx")] == 3 and (k, "guest") not in owned


def test_no_answer_keeps_the_list_and_asks_again_soon(album, monkeypatch):
    app = album
    day = time.strftime("%Y-%m-%d")
    card = {"deezer_id": 1, "title": "New", "artist": "D", "release_date": day, "new": True, "in_library": False}
    monkeypatch.setattr(listen, "releases_of", lambda *a, **k: [dict(card)])
    assert [r["title"] for r in listen.refresh_new(app)] == ["New"]

    def down(*a, **k):
        raise httpx.ConnectError("no network")
    monkeypatch.setattr(listen, "releases_of", down)
    assert [r["title"] for r in listen.refresh_new(app)] == ["New"]
    d = listen.read_json(listen._new_path(app))
    assert d["failed"] == 1 and not listen._new_stale(d, 3)
    assert listen._new_stale({**d, "at": time.time() - listen.NEW_RETRY_S - 1}, 3)


def test_deezer_quota_is_not_kept(app, monkeypatch):
    monkeypatch.setattr("hearth.metadata.http.time.sleep", lambda _: None)
    quota = {"error": {"type": "Exception", "message": "Quota limit exceeded", "code": 4}}
    with app.db.session() as s:
        s.add(HttpCache(key="https://x.test/a", status=200, body=json.dumps(quota), fetched_at=now_ms()))
    api = ApiClient(app.db, "t")
    answers = [quota, {"data": [1]}]
    api.http = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=answers.pop(0) if answers else quota)))
    assert api.get_json("https://x.test/a") == {"data": [1]} and api.missed == 0
    assert api.get_json("https://x.test/b") is None and api.missed == 1
    with app.db.session() as s:
        assert s.get(HttpCache, "https://x.test/b") is None
