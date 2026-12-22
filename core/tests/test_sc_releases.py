"""«Новые релизы» from SoundCloud (owner 2026-12-12): only what the artist put out on SoundCloud alone."""

import time

from hearth.api import listen
from hearth.ingest.sources import scsets

TODAY = time.strftime("%Y-%m-%d")


def up(tid, title, artist=None, user="WENARO", date=TODAY, dur=120_000):
    return {"kind": "track", "id": tid, "title": title, "duration": dur, "created_at": date + "T00:00:00Z",
            "user": {"username": user, "permalink": "wenarx"}, "permalink_url": f"https://soundcloud.com/wenarx/{tid}",
            "publisher_metadata": {"artist": artist} if artist else {}}


class Dz:
    """Deezer stub: track search results and full tracks."""

    def __init__(self, found=(), full=None):
        self.found, self.full = list(found), full or {}

    def get_json(self, url, params=None, max_age_ms=None):
        if "/search/track" in url:
            return {"data": self.found}
        return self.full.get(int(url.rsplit("/", 1)[1]), {})


def run(app, monkeypatch, ups, sets=(), dz=None, lib=frozenset(), dz_titles=frozenset(), cache=None, accounts=None,
        dz_dated=(), days=listen.NEW_DAYS):
    accounts = accounts or [{"kind": "user", "id": 1, "username": "WENARO", "permalink": "wenarx", "track_count": 9,
                             "followers_count": 10}]
    monkeypatch.setattr(scsets, "users", lambda q, limit=10: accounts)
    monkeypatch.setattr(scsets, "uploads", lambda uid, limit=50: ups if uid == 1 else [up(99, "старое", date="2020-01-01")])
    monkeypatch.setattr(scsets, "sets_of", lambda uid, limit=20: list(sets))
    return listen.sc_releases(app, dz or Dz(), "WENARO", "wenaro", set(dz_titles), set(lib) | {"tvoydrug"}, set(),
                              set(), {} if cache is None else cache, dz_dated=list(dz_dated), days=days)


def test_soundcloud_only_uploads_are_releases(app, monkeypatch):
    got = run(app, monkeypatch, [up(1, "boost++ (prod. graveshard)"), up(2, "tvoydrug"),  # tvoydrug: in the library up(3, "snippet", dur=20_000),
                                 up(4, "old", date="2020-01-01")])
    assert [(r["title"], r["deezer_id"], r["record_type"]) for r in got] == [("boost++ (prod. graveshard)", -1, "single")]


def test_what_the_store_has_is_not_soundcloud_only(app, monkeypatch):
    # «Jealous (Зависть)» is «Jealous» there; a duet under its first artist, spelled otherwise, with ours on it
    dz = Dz([{"id": 7, "title": "Jealous", "artist": {"name": "9mice"}},
             {"id": 8, "title": "TAKTAK", "artist": {"name": "Stantsia metro Gorkovskaya"}}],
            {8: {"contributors": [{"name": "Stantsia"}, {"name": "WENARO"}]}})
    got = run(app, monkeypatch, [up(1, "WENARO, 9mice - Jealous (Зависть)"), up(2, "TAKTAK", "WENARO, Станция")], dz=dz)
    assert got == []


def test_a_namesakes_reupload_is_not_the_artists(app, monkeypatch):
    # the account matched by name, but this upload is someone else's song
    assert run(app, monkeypatch, [up(1, "Три дня дождя x неисправность - Время наркотик")]) == []


def test_an_account_without_evidence_is_not_used(app, monkeypatch):
    # a namesake with no song of the library's: nothing, and that is remembered for a week
    cache = {}
    stranger = [{"kind": "user", "id": 2, "username": "wenaro", "permalink": "x", "track_count": 3}]
    assert run(app, monkeypatch, [up(1, "boost++")], accounts=stranger, cache=cache) == []
    assert cache["wenaro"]["uid"] is None


def test_a_new_set_is_one_release_and_its_tracks_are_not_singles(app, monkeypatch):
    a, b = up(1, "Track 1"), up(2, "Track 2")
    s = {"kind": "playlist", "id": 50, "title": "27mix", "set_type": "album", "created_at": TODAY, "track_count": 2,
         "user": {"username": "WENARO"}, "tracks": [a, b]}
    ups = [a, b, up(3, "tvoydrug", date="2026-01-01")]  # a library song: the account is the artist's
    got = run(app, monkeypatch, ups, sets=[s])
    assert [(r["title"], r["deezer_id"]) for r in got] == [("27mix", 50)]
    assert run(app, monkeypatch, ups, sets=[s], dz_titles={"27mix"}) == []  # the store has the album


def test_a_single_upload_opens_as_a_one_track_set(monkeypatch):
    monkeypatch.setattr(scsets, "api", lambda path, q=None: up(5, "WENARO - scandal"))
    scsets._SETS.clear()
    pl = scsets.get_set(-5)
    assert pl["id"] == -5 and pl["title"] == "scandal" and [t["id"] for t in pl["tracks"]] == [5]
    assert scsets.card(pl)["record_type"] == "single"


def test_a_heard_upload_stays_new(app, tmp_path):
    """LXNER «бесишь» (owner 2026-12-14): played from «Новые релизы» → «Поток» cache, gone from the list at its next
    refresh. Only a library track hides it; its account still counts as evidence."""
    from hearth.db.models import IngestItem, Track
    from hearth.library.scanner import scan
    from tests.conftest import make_mp3

    src = tmp_path / "src"
    make_mp3(src / "1.mp3", "бесишь", "LXNER", "x", freq=300)
    make_mp3(src / "2.mp3", "другой", "LXNER", "x", freq=500)
    scan(app, src)
    with app.db.session() as s:
        heard, kept = (s.query(Track).filter(Track.title == t).one() for t in ("бесишь", "другой"))
        heard.preview = True
        for sid, t in ((11, heard), (12, kept)):
            s.add(IngestItem(id=f"i{sid}", user_id=app.user_id, query=t.title, origin="listen", status="done", track_id=t.id,
                             canon_json={"extra": {"sc_id": sid, "direct": {"url": f"https://soundcloud.com/lxner/{sid}"}}},
                             created_at=1, updated_at=1, asked_at=0))
    with app.db.session() as s:
        links, ids = listen._sc_known(s, app.user_id)
    assert ids == {12} and links == {"lxner"}


def test_artist_page_lists_all_time_and_marks_owned(app, monkeypatch):
    """«Только на SoundCloud» (owner 2026-12-14): every SoundCloud-only upload, old ones and library ones too."""
    accounts = [{"kind": "user", "id": 1, "username": "WENARO", "permalink": "wenarx", "track_count": 9, "followers_count": 10}]
    ups = [up(1, "boost++"), up(2, "tvoydrug"), up(3, "старьё", date="2021-06-30")]
    monkeypatch.setattr(scsets, "users", lambda q, limit=10: accounts)
    monkeypatch.setattr(scsets, "uploads", lambda uid, limit=50: ups)
    monkeypatch.setattr(scsets, "sets_of", lambda uid, limit=20: [])
    got = listen.sc_releases(app, Dz(), "WENARO", "wenaro", set(), {"tvoydrug"}, set(), set(), {}, days=None, owned_too=True)
    assert [(r["title"], r["in_library"]) for r in got] == [("boost++", False), ("tvoydrug", True), ("старьё", False)]
    new = listen.sc_releases(app, Dz(), "WENARO", "wenaro", set(), {"tvoydrug"}, set(), set(), {})
    assert [r["title"] for r in new] == ["boost++"]  # «Новые релизы»: fresh and not owned, as before


def test_set_exclusive_mark(app, monkeypatch):
    class Api:
        def get_json(self, url, params=None, **_):
            return {"data": [{"title": "BANDANA I", "artist": {"name": "kizaru"}}]}
    monkeypatch.setattr(listen, "_api", lambda app: Api())
    card = lambda t, kind="album", artist="Big Baby Tape": {"title": t, "record_type": kind, "artist": artist}  # noqa: E731
    assert not listen._set_exclusive(app, card("BANDANA I (with kizaru)"))  # the store has it under kizaru
    assert not listen._set_exclusive(app, card("BIG BABY TAPE — «DRAGONBORN» [FULL]", artist="someone"))  # a re-upload
    assert not listen._set_exclusive(app, card("my mix", kind="сет"))  # a playlist, not a release
    assert listen._set_exclusive(app, card("27mix", artist="WENARO"))


def test_the_store_release_under_another_spelling_is_not_exclusive(app, monkeypatch):
    # suziksss (owner 2026-12-14): both were in «Ещё у исполнителя» and in «Только на SoundCloud»
    remix = up(1, "Зайка! Remix ft. MERTCAET")  # «Зайка! (Remix)» in the store
    typo = up(2, "ЗАПОМИЛОСЬ", date="2025-02-14")  # «ЗАПОМНИЛОСЬ» in the store, the same day
    other = up(3, "ЗАПОМИЛОСЬ 2", date="2025-02-14")
    later = up(4, "ЗАПОМИЛОСЬ", date="2025-06-01")  # months apart: another song
    res = run(app, monkeypatch, [remix, typo, other, later, up(9, "tvoydrug")], dz_titles={"зайка", "запомнилось"},
              dz_dated=[("2025-02-14", "запомнилось")], days=None)
    assert [r["deezer_id"] for r in res] == [-3, -4]


def test_new_mark(monkeypatch):
    old = time.strftime("%Y-%m-%d", time.localtime(time.time() - 90 * 86_400))
    assert listen._is_new(TODAY) and not listen._is_new(old) and not listen._is_new(None)


def test_search_shows_one_row_per_recording(monkeypatch):
    """owner 2026-12-22: Big Baby Tape «4x4» twice — his own upload and a label page's."""
    a = "Big Baby Tape"
    found = [up(3, f"{a} – 4x4", user="Finesse Music", dur=193_706), up(1, "4x4", a, user=a, dur=189_958),
             up(2, f"{a} - 4x4", "Русская Рэп-Сцена", user="Русская Рэп-Сцена", dur=189_920),
             up(4, f"{a} - 4x4 (SLOWED & REVERB)", user="glazzy", dur=191_000), up(5, f"{a} - 4x4", user="live", dur=240_000),
             up(6, "Travis Scott - 4x4", user="Travis Scott", dur=190_628)]
    monkeypatch.setattr(scsets, "api", lambda path, q=None: {"collection": found})
    assert sorted(t["id"] for t in scsets.search_tracks("Big Baby Tape 4x4", 10)) == [1, 4, 5]
    assert sorted(t["id"] for t in scsets.search_tracks("4x4", 10)) == [1, 4, 5, 6]
