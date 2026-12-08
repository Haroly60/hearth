"""«Не этого исполнителя» (owner 2026-12-06): a hidden Deezer release leaves the discography, new releases and
every «Поток» candidate list."""
from hearth.api import listen
from hearth.db.models import HiddenRelease
from hearth.library.hidden import hidden_dz, listed, set_hidden
from hearth.recs import engine


class FakeApi:
    def __init__(self, answers):
        self.answers = answers

    def get_json(self, url, params=None, **_):
        for k, v in self.answers.items():
            if url.endswith(k):
                return v
        return {}


def test_hide_and_show_again(app):
    set_hidden(app, "dz:931034251", "Sodden Superstar", "drowsyy", True)
    assert hidden_dz(app) == {931034251}
    with app.db.session() as s:
        assert [r["title"] for r in listed(s, app.user_id)] == ["Sodden Superstar"]
        assert s.get(HiddenRelease, (app.user_id, "dz:931034251")).value == 1
    set_hidden(app, "dz:931034251", "Sodden Superstar", "drowsyy", False)
    assert hidden_dz(app) == set()


def test_graph_drops_hidden_album_tracks(app):
    set_hidden(app, "dz:7", "Sleepy Nights", "drowsyy", True)
    g = engine.Graph(app)
    g.api = FakeApi({"/artist/1/top": {"data": [
        {"id": 1, "title": "own", "album": {"id": 5}},
        {"id": 2, "title": "namesake", "album": {"id": 7}},
    ]}})
    assert [t["title"] for t in g.top(1)] == ["own"]


def test_discography_marks_hidden_and_new_releases_skip_it(app, monkeypatch):
    set_hidden(app, "dz:7", "Sleepy Nights", "drowsyy", True)
    monkeypatch.setattr(listen, "_artist_id", lambda app, api, name: 1)
    api = FakeApi({
        "/artist/1/albums": {"data": [
            {"id": 5, "title": "MOONCHILD", "record_type": "album", "release_date": "2021-07-01", "nb_tracks": 9},
            {"id": 7, "title": "Sleepy Nights", "record_type": "album", "release_date": "2024-03-25", "nb_tracks": 20},
        ]},
    })
    monkeypatch.setattr(listen, "_drop_absorbed", lambda api, cards: cards)
    cards = listen.releases_of(app, "drowsyy", owned={}, api=api)
    assert {c["title"]: c["hidden"] for c in cards} == {"MOONCHILD": False, "Sleepy Nights": True}
