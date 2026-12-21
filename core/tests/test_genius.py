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
