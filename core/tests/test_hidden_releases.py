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


def _albums(n_owned_labels=2):
    owned = [{"id": 10 + i, "title": f"own{i}", "record_type": "album", "release_date": "2021-01-01", "nb_tracks": 9}
             for i in range(n_owned_labels)]
    return owned + [
        {"id": 20, "title": "Shea Butter Cup", "record_type": "album", "release_date": "2026-03-16", "nb_tracks": 10},
        {"id": 21, "title": "Tiredness", "record_type": "album", "release_date": "2024-08-19", "nb_tracks": 30},
        {"id": 22, "title": "SO AWFUL", "record_type": "single", "release_date": "2024-01-01", "nb_tracks": 1},
        {"id": 23, "title": "new label single", "record_type": "single", "release_date": "2024-01-01", "nb_tracks": 1},
    ]


def _details():
    me = {"id": 1, "name": "drowsyy"}
    many = [{"id": 100 + i, "name": f"stranger{i}"} for i in range(7)]
    return {
        "/album/10": {"label": "CEPHALON/pixiesquad", "genre_id": 116, "contributors": [me], "artist": me},
        "/album/11": {"label": "Adam Music", "genre_id": 106, "contributors": [me], "artist": me},
        "/album/20": {"label": "Respite Records", "genre_id": 106, "nb_tracks": 10, "contributors": many + [me], "artist": many[0]},
        "/album/21": {"label": "SWR Records", "genre_id": 132, "nb_tracks": 30, "contributors": [me], "artist": me},
        "/album/22": {"label": "HOOD MONEY", "genre_id": 116, "nb_tracks": 1, "contributors": many[:4] + [me], "artist": many[0]},
        "/album/23": {"label": "VK Records", "genre_id": 132, "nb_tracks": 1, "contributors": [me], "artist": me},
    }


def test_namesake_releases_are_folded_not_hidden(app, monkeypatch):
    """drowsyy 2026-12-21: a sleep-music compilation of strangers and a 30-track album of a foreign label + genre
    look like a namesake's; a posse cut and a single on a new label do not (artists change labels)."""
    monkeypatch.setattr(listen, "_artist_id", lambda app, api, name: 1)
    monkeypatch.setattr(listen, "_drop_absorbed", lambda api, cards: cards)
    api = FakeApi({"/artist/1/albums": {"data": _albums()}, **_details()})
    owned = {("own0", "drowsyy"): 9, ("own1", "drowsyy"): 9}
    cards = {c["title"]: c for c in listen.releases_of(app, "drowsyy", owned=owned, api=api)}
    assert {t for t, c in cards.items() if c.get("suspect")} == {"Shea Butter Cup", "Tiredness"}
    assert not cards["Tiredness"]["hidden"]
    # «Это его»: shown again for good
    set_hidden(app, "dz:21", "Tiredness", "drowsyy", False)
    cards = {c["title"]: c for c in listen.releases_of(app, "drowsyy", owned=owned, api=api)}
    assert {t for t, c in cards.items() if c.get("suspect")} == {"Shea Butter Cup"}


def test_namesakes_need_evidence(app, monkeypatch):
    """With fewer than two owned releases there is nothing to compare labels with: only compilations count."""
    monkeypatch.setattr(listen, "_artist_id", lambda app, api, name: 1)
    monkeypatch.setattr(listen, "_drop_absorbed", lambda api, cards: cards)
    api = FakeApi({"/artist/1/albums": {"data": _albums(1)}, **_details()})
    cards = listen.releases_of(app, "drowsyy", owned={("own0", "drowsyy"): 9}, api=api)
    assert {c["title"] for c in cards if c.get("suspect")} == {"Shea Butter Cup"}
