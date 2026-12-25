"""Nobody who is on a song is lost (owner 2026-12-25: MERTCAET «LuvDemon» with suziksss)."""

from hearth.db.ids import uuid7
from hearth.db.models import Track
from hearth.library import credits
from hearth.metadata.sources import dz_pic


def test_who_the_store_has_left_out():
    f = credits.left_out
    assert f(["MERTCAET", "suziksss"], ["MERTCAET"]) == ["suziksss"]
    assert f(["Rolso", "Jefe"], ["Rolso & Jefe"]) == []  # glued
    assert f(["LXNER", "lazzy"], ["Lxner", "Lazyy"]) == []  # spelt another way
    assert f(["GONE.Fludd", "Killah"], ["GONE.Fludd", "TVETH"]) == []  # the store names somebody else: it knows better
    assert f(["Jost"], ["Пошлая Молли"]) == []


def _track(app, title, artists, **kw):
    with app.db.session() as s:
        app.writer(s).create(Track, id=(i := uuid7()), user_id=app.user_id, title=title, artists_json=artists, duration_ms=120_000, file_hash=i, **kw)
    return i


def _artists(app, i):
    with app.db.session() as s:
        return s.get(Track, i).artists_json


def test_cut_by_a_match_come_back_but_not_what_was_changed_by_hand(app):
    cut = _track(app, "LuvDemon", ["MERTCAET", "suziksss"], match_status="auto")
    hand = _track(app, "Other", ["A", "Guest"], match_status="auto")
    for i, steps in ((cut, [["MERTCAET"]]), (hand, [["A"], ["A", "B"], ["A"]])):
        for a in steps:
            with app.db.session() as s:
                app.writer(s).update(s.get(Track, i), artists_json=a)
    assert credits.bring_back(app) == 1 and credits.bring_back(app) == 0
    assert _artists(app, cut) == ["MERTCAET", "suziksss"] and _artists(app, hand) == ["A"]


class Genius:
    def __init__(self, song):
        self._song = song

    def song(self, title, artists):
        return self._song


def test_genius_adds_only_when_sure():
    song = {"title": "LuvDemon", "primary_artists": [{"name": "MERTCAET"}], "featured_artists": [{"name": "suziksss"}]}
    assert credits.missing(Genius(song), "LuvDemon", ["Mertcaet"]) == ["suziksss"]
    assert credits.missing(Genius(song), "LuvDemon", ["MERTCAET", "Кто-то ещё"]) == []  # we know somebody Genius does not
    assert credits.missing(Genius(song), "LuvDemon (Remix)", ["MERTCAET"]) == []
    assert credits.missing(Genius(song), "LuvDemon", ["suziksss"]) == []  # the guest first: another entry of the song
    assert credits.missing(Genius(None), "LuvDemon", ["MERTCAET"]) == []


def test_deezers_grey_picture_is_no_cover():
    assert dz_pic("https://cdn-images.dzcdn.net/images/cover//1000x1000-000000-80-0-0.jpg") is None
    assert dz_pic("https://cdn-images.dzcdn.net/images/cover/ab/1000x1000-000000-80-0-0.jpg") and dz_pic(None) is None
