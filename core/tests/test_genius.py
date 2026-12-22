"""Genius (owner 2026-12-21): the artist's description and links; plain lyrics where nothing else has them."""
import httpx
import pytest

from hearth.metadata import genius
from hearth.metadata.genius import Genius, GeniusDown, _bio, lyrics_from_page

PAGE = """<html><div data-lyrics-container="true" class="x"><div data-exclude-from-selection="true">5 Contributors
<span>Веном Lyrics</span></div>[Текст песни «Веном»]<br/><br/>[Припев: suziksss]<br/>Просто <i>убей</i> меня<br/>Ха-ха</div>
<div>ad</div><div data-lyrics-container="true">[Куплет 1]<br/>Эй, мне\u200b грустно</div></html>"""


def test_lyrics_from_page_skips_the_header_and_the_page_title():
    assert lyrics_from_page(PAGE) == "[Припев: suziksss]\nПросто убей меня\nХа-ха\n\n[Куплет 1]\nЭй, мне грустно"


def test_bio_stops_at_the_rule_and_keeps_outside_links():
    paras, links = _bio('<p>Лев — <a href="https://genius.com/artists/Pixie">pixie</a>.</p><hr><h3><a href="https://genius.com/x">Дискография</a></h3>'
                        '<ul><li><a href="http://t.me/nwbdrowsyy" rel="nofollow">Телеграм-канал</a></li></ul>')
    assert paras == ["Лев — pixie."]
    assert links == [{"label": "Телеграм-канал", "url": "http://t.me/nwbdrowsyy"}]


class Api:
    def __init__(self, answers, page=b""):
        self.answers, self.page = answers, page

    def get_json(self, url, params=None, **_):
        for k, v in self.answers.items():
            if url.endswith(k) and (not isinstance(v, tuple) or v[0] in str(params)):
                return v[1] if isinstance(v, tuple) else v
        return None

    def get_bytes(self, url, timeout=None):
        return self.page

    def cached_json(self, url, params=None):
        return False, None


@pytest.fixture(autouse=True)
def _fresh():
    genius.reset()
    yield
    genius.reset()


def hits(*results):
    return {"response": {"sections": [{"hits": [{"result": r} for r in results]}]}}


def test_namesakes_are_told_apart_by_a_library_song():
    api = Api({
        "/search/artist": hits({"id": 1, "name": "Drowsy"}, {"id": 2, "name": "drowsy"}),
        "/search/song": hits({"title": "Яркий сон", "primary_artist": {"id": 2, "name": "drowsy"}}),
        "/artists/2": {"response": {"artist": {"id": 2, "name": "drowsy", "url": "u", "description": {"html": "<p>Он.</p>"},
                                               "image_url": "https://images.genius.com/default_avatar_300.png"}}},
    })
    a = Genius(api).artist("drowsy", ["Яркий сон"])
    assert a["id"] == 2 and a["bio"] == ["Он."] and a["image"] is None


def test_no_artist_without_a_sure_match():
    api = Api({"/search/artist": hits({"id": 1, "name": "Drowsy Maggie"})})
    assert Genius(api).artist("drowsy") is None


def test_lyrics_need_the_same_title_artist_and_complete_text():
    song = {"title": "Веном", "artist_names": "suziksss & swwwwqqqt", "primary_artist": {"name": "suziksss & swwwwqqqt"},
            "lyrics_state": "complete", "url": "https://genius.com/x"}
    g = Genius(Api({"/search/song": hits(song)}, PAGE.encode()))
    assert g.lyrics("Веном", ["swwwwqqqt"])["plainLyrics"].startswith("[Припев")
    assert g.lyrics("Веном 2", ["suziksss"]) is None
    assert g.lyrics("Веном", ["someone"]) is None
    g = Genius(Api({"/search/song": hits({**song, "lyrics_state": "unreleased"})}, PAGE.encode()))
    assert g.lyrics("Веном", ["suziksss"]) is None


def test_cut_off_genius_is_left_alone_and_says_why():
    """owner 2026-12-21 (Windows: 12 minutes and nothing): no answer once → every call fails at once for a while."""
    calls = []

    class Down(Api):
        def get_json(self, url, params=None, **k):
            calls.append(url)
            assert k.get("tries") == 1 and k.get("timeout") and k.get("strict")
            raise httpx.ConnectError("blocked")

    g = Genius(Down({}))
    with pytest.raises(GeniusDown):
        g.artist("drowsyy")
    with pytest.raises(GeniusDown):
        g.lyrics("Май", ["drowsyy"])
    assert len(calls) == 1
    st = genius.status()
    assert st and "подключиться" in st["down"] and st["retry_in"] > 500
    genius.reset()
    assert genius.status() is None


def test_with_the_users_key_the_official_api_is_asked():
    """owner 2026-12-21 (Windows: 403 «not a robot» from the site): the user's own key → api.genius.com, Bearer."""
    asked = []

    class Official(Api):
        def get_json(self, url, params=None, headers=None, **_):
            asked.append((url, headers))
            if url.endswith("/search"):
                return {"response": {"hits": [{"result": {"title": "Покой", "primary_artist": {"id": 7, "name": "White Punk"}}}]}}
            if url.endswith("/artists/7"):
                return {"response": {"artist": {"id": 7, "name": "White Punk", "url": "https://genius.com/artists/White-punk",
                                                "description": {"html": "<p>Рэп и рок.</p>"}, "image_url": "https://images.genius.com/p.jpg"}}}
            return None

    a = Genius(Official({}), "tok").artist("White Punk")
    assert a["bio"] == ["Рэп и рок."] and a["image"] == "https://images.genius.com/p.jpg"
    assert all(u.startswith("https://api.genius.com/") and h == {"Authorization": "Bearer tok"} for u, h in asked)


def test_a_wrong_key_is_not_kept(app, monkeypatch):
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app
    from hearth.metadata.http import ApiClient, BadResponse

    def answer(self, url, params=None, headers=None, **k):
        if headers and headers["Authorization"] == "Bearer secret":
            raise BadResponse("HTTP 401")
        return {"response": {"hits": []}}

    monkeypatch.setattr(ApiClient, "get_json", answer)
    c = TestClient(create_app(app, start_workers=False))
    r = c.put("/genius/key", json={"token": "secret"})
    assert r.status_code == 400 and "Client Access Token" in r.json()["detail"]
    assert app.cfg.genius_token == ""
    assert c.put("/genius/key", json={"token": " good "}).json() == {"ok": True, "why": "", "key": True}
    assert app.cfg.genius_token == "good" and c.get("/artists/photos").json()["genius_key"] is True
    assert "genius_token" not in c.get("/settings").json()  # never shown back
    assert c.put("/genius/key", json={"token": ""}).json()["key"] is False


def test_a_name_with_its_latin_spelling_in_brackets_is_the_same_artist():
    """owner 2026-12-22: no photo or description for «Пошлая Молли» — Genius calls her «Пошлая Молли (Poshlaya Molly)»."""
    api = Api({
        "/search/artist": hits({"id": 7, "name": "Пошлая Молли (Poshlaya Molly)"}),
        "/artists/7": {"response": {"artist": {"id": 7, "name": "Пошлая Молли (Poshlaya Molly)", "url": "u",
                                               "description": {"html": "<p>Группа.</p>"}}}},
    })
    assert Genius(api).artist("Пошлая Молли")["id"] == 7
    assert Genius(api).artist("Poshlaya Molly")["id"] == 7


def test_clean_name_drops_the_latin_spelling_and_translation_only():
    from hearth.metadata.genius import clean_name

    assert clean_name("Спать с тобой (Sleep with You)") == "Спать с тобой"
    assert clean_name("Пошлая Молли (Poshlaya Molly)") == "Пошлая Молли"
    assert clean_name("Ауф (feat. Big Baby Tape)") == "Ауф (feat. Big Baby Tape)"
    assert clean_name("USB (treepside remix)") == "USB (treepside remix)"


def test_a_song_only_genius_knows_is_added_by_text_with_its_year_and_cover(app, monkeypatch):
    """owner 2026-12-22: «Пошлая Молли Спать с тобой» — no store has it, the search showed nothing."""
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app
    from hearth.db.models import IngestItem
    from hearth.ingest.canon import CanonResolver

    song = {"id": 7, "title": "Спать с тобой (Sleep with You)", "primary_artist": {"name": "Пошлая Молли (Poshlaya Molly)"},
            "release_date": "2018-01-26", "release_date_components": {"year": 2018},
            "song_art_image_url": "https://images.genius.com/x.1000x1000x1.png"}
    tr = dict(song, id=8, primary_artist={"name": "Genius English Translations"}, title="Пошлая Молли - Спать с тобой")
    monkeypatch.setattr(CanonResolver, "options", lambda self, q, limit=8: [])
    monkeypatch.setattr(Genius, "search_songs", lambda self, q, cache=True: [song, tr])
    monkeypatch.setattr(Genius, "song_full", lambda self, sid, cache=True: song)
    c = TestClient(create_app(app, start_workers=False))
    rows = c.get("/ingest/genius", params={"q": "Пошлая Молли Спать с тобой"}).json()
    assert [(r["title"], r["artists"], r["year"]) for r in rows] == [("Спать с тобой", ["Пошлая Молли"], 2018)]
    iid = c.post("/ingest", json={"query": "Пошлая Молли - Спать с тобой", "genius_id": 7}).json()["id"]
    with app.db.session() as s:
        canon = s.get(IngestItem, iid).canon_json
    assert canon["source"] == "text" and canon["year"] == 2018 and canon["cover_url"].endswith("1000x1000x1.png")
    assert canon["title"] == "Спать с тобой" and canon["artists"] == ["Пошлая Молли"]


def test_cover_only_of_that_very_release():
    """owner 2026-12-22: Genius as the reserve for covers; a wrong picture is worse than none."""
    song = {"id": 5, "title": "жалость (pity)", "artist_names": "рэйчи (reychi) & pyatno", "primary_artist": {"name": "рэйчи (reychi)"},
            "song_art_image_url": "https://images.genius.com/song.png"}
    full = {"response": {"song": {"album": {"name": "спокойно (calmly)", "cover_art_url": "https://images.genius.com/album.png"}}}}
    g = Genius(Api({"/search/song": hits(song), "/songs/5": full}))
    assert g.cover("жалость", ["Рэйчи"], "спокойно") == "https://images.genius.com/album.png"
    assert g.cover("жалость", ["Рэйчи"], "другой альбом") is None
    assert g.cover("жалость", ["Рэйчи"], "жалость") == g.cover("жалость", ["Рэйчи"]) == "https://images.genius.com/song.png"
    assert g.cover("жалость", ["Кто-то", "pyatno"]) is None  # the second artist's namesake song
    assert g.cover("жалость (X remix)", ["Рэйчи"]) is None and g.cover("", ["Рэйчи"]) is None


def test_genius_cover_is_kept_and_a_removed_one_stays_removed(app, monkeypatch):
    import io

    from PIL import Image

    from hearth.db.ids import uuid7
    from hearth.db.models import Album, Cover, Track
    from hearth.library.genres import genius_covers

    buf = io.BytesIO()
    Image.new("RGB", (1000, 1000), (200, 30, 30)).save(buf, "PNG")
    asked = []
    monkeypatch.setattr(Genius, "cover", lambda self, t, a, al=None: asked.append(t) or "https://images.genius.com/x.png")
    monkeypatch.setattr("hearth.library.genres.ApiClient.get_bytes", lambda self, url, timeout=None: buf.getvalue())
    aid = uuid7()
    with app.db.session() as s:
        w = app.writer(s)
        w.create(Album, id=aid, user_id=app.user_id, title="сбежим", artists_json=["drowsyy"])
        s.flush()
        w.create(Track, id=uuid7(), user_id=app.user_id, file_hash="h", title="сбежим", artists_json=["drowsyy"], album_id=aid,
                 duration_ms=1000, added_at=1)
    assert genius_covers(app) == 1 and genius_covers(app) == 0 and asked == ["сбежим"]
    with app.db.session() as s:
        c = s.get(Cover, s.get(Album, aid).cover_file_hash)
        assert c.source == "genius" and c.width == 640 and (app.cfg.covers_dir / c.path_rel).exists()
        app.writer(s).update(s.get(Album, aid), cover_file_hash=None)
    assert genius_covers(app) == 0 and asked == ["сбежим"]
