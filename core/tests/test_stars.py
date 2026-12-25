"""2026-12-25: words behind asterisks from Genius; the order of «Любимое»."""
from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.library.stars import starred, uncover

FULL = "[Припев]\nЯ иду домой, мне похуй на всех\nНахуй\nЭй, это новый день\n[Куплет 1]\nМы снова тут, сука, рядом"


def test_only_the_hidden_word_changes():
    lrc = "[00:10.00] Я иду домой, мне по**й на всех\n[00:12.50]На**й\n[00:14.00] Эй, это новый день\n[00:16.00]Мы снова тут, С*ка, рядом"
    assert uncover(lrc, FULL) == ("[00:10.00] Я иду домой, мне похуй на всех\n[00:12.50]Нахуй\n[00:14.00] Эй, это новый день\n"
                                  "[00:16.00]Мы снова тут, Сука, рядом")


def test_another_song_or_a_star_of_another_kind_changes_nothing():
    for t in ("[00:01.00]Совсем другие слова, по**й и всё", "*Execute* мне на всех", "Я иду домой, мне по**т на всех", "Я иду ****"):
        assert uncover(t, FULL) == t
    assert not starred("*Execute*") and not starred("[00:01.00]слова") and not starred(None) and starred("на**й")


def test_genius_with_the_same_stars():
    assert uncover("мне по**й на всех", "мне по**й на всех") == "мне по**й на всех"


def test_the_order_of_favourites(app):
    client = TestClient(create_app(app))
    order = lambda: client.get("/favorites/order").json()  # noqa: E731
    put = lambda items, moved=None: client.put("/favorites/order", json={"items": items, "moved": moved})  # noqa: E731
    a, b, c, d = "artist:x", "album:1", "playlist:2", "artist:y:z"
    assert order() == []
    assert put([a, b, c], a).status_code == 200 and order() == [a, b, c]
    put([c, a, b], c)
    assert order() == [c, a, b]
    put([c, a, d, b], d)
    assert order() == [c, a, d, b]
    put([b, a, c, d])
    assert order() == [b, a, c, d]
    assert put(["track:1"]).status_code == 400
