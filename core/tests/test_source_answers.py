"""A source that did not answer is not «нет такого трека» (2026-12-20: a friend could not add a track from an album, and
neither the app nor the report said why), and a misremembered title gets a hint."""

import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from hearth import complaints as C
from hearth.api.app import create_app
from hearth.ingest import pipeline as P
from hearth.ingest.canon import Canon, CanonResolver
from hearth.ingest.sources.hitparad import HitParad

from .test_fallback import Src, cand, run


class Down(Src):
    def search(self, canon, limit=8):
        raise RuntimeError(self.error)


def hp(status, text):
    return HitParad(http=httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(status, text=text))))


def test_hitparad_tells_nothing_found_from_a_refusal():
    c = Canon(title="Song", artists=["Art"])
    assert hp(404, "<title>404 - страница не найдена на Hitparad.fm</title>").search(c) == []
    assert hp(200, "<title>Art song — слушать на Hitparad.fm</title>").search(c) == []
    for status, text in ((403, "Hitparad.fm"), (500, ""), (404, "nginx"), (200, "<title>Доступ ограничен</title>")):
        with pytest.raises(RuntimeError):
            hp(status, text).search(c)


@pytest.mark.parametrize("sources,said", [
    ([Down("youtube", [], "HTTP Error 403"), Down("hitparad", [], "HTTP 500"), Src("soundcloud", [])], "не ответили YouTube и hitparad"),
    ([Src("youtube", []), Down("soundcloud", [], "timed out")], "не ответил SoundCloud"),
    ([Src("youtube", [cand("youtube", "a")], "HTTP Error 403: Forbidden"), Src("soundcloud", [])], "не ответил YouTube"),
])
def test_not_found_names_who_did_not_answer(app, monkeypatch, sources, said):
    it = run(app, monkeypatch, sources, origin="search", explicit=None)
    assert it.status == "not_found" and it.reasons_json[0] == f"{said} — {P.LATER}"


def test_everyone_answered_nothing_is_blamed(app, monkeypatch):
    it = run(app, monkeypatch, [Src("youtube", []), Src("soundcloud", [cand("soundcloud", "a")], "DRM protected")], origin="search")
    assert it.status == "not_found" and not any(P.LATER in r for r in it.reasons_json)
    it = run(app, monkeypatch, [Down("youtube", [], "timed out"), Down("soundcloud", [], "timed out")], origin="search")
    assert it.reasons_json[0] == P.NET_DOWN and not any("не ответил" in r for r in it.reasons_json)


def test_a_doubtful_find_says_it_too(app, monkeypatch):
    it = run(app, monkeypatch, [Down("youtube", [], "HTTP 500"), Src("soundcloud", [cand("soundcloud", "a", explicit=False)])], origin="search")
    assert it.status == "review" and it.reasons_json[0].startswith("не ответил YouTube")
    assert not it.candidate_json.get("down")  # only told: it is not searched again at every listen


def test_the_report_has_what_could_not_be_added(app, monkeypatch):
    secret = f"HTTP 500 at {app.cfg.data_dir}/x https://a.b/c?sig=SECRET"
    run(app, monkeypatch, [Down("youtube", [], secret), Src("soundcloud", [])], origin="search")
    assert C.report(app)["not_added"] == []  # only a tester's
    app.cfg.beta_tester = True
    c = TestClient(create_app(app, start_workers=False))
    r = c.get("/complaints/report").json()
    [x] = r["not_added"]
    assert x["title"] == "Song" and x["from"] == "search" and x["sources"]["soundcloud"] == {"found": 0}
    assert "HTTP 500" in x["sources"]["youtube"]["error"]
    text = json.dumps(r, ensure_ascii=False)
    for bad in (str(app.cfg.data_dir), str(Path.home()), "SECRET"):
        assert bad not in text
    c.post("/complaints/report/saved", json={"made_at": r["made_at"]})
    assert c.get("/complaints/report").json()["not_added"] == []


class FakeDeezer:
    def __init__(self):
        self.songs = [self.song(1, "На грязном (Диана)"), self.song(2, "Бандана"), self.song(3, "Быть богатым")]

    @staticmethod
    def song(i, title, artist="Платина"):
        return {"id": i, "title": title, "artist": {"name": artist}, "duration": 126, "album": {"id": 9, "title": "A"}}

    def get_json(self, url, params=None, **kw):
        q = (params or {}).get("q", "")
        if "/search/artist" in url:
            return {"data": [{"id": 7, "name": "Платина", "nb_fan": 5}] if q.lower() == "платина" else []}
        if "/track/" in url:
            return next(s for s in self.songs if str(s["id"]) == url.rsplit("/", 1)[1])
        if url.endswith("/top") or q.startswith('artist:"Платина"') and "track:" not in q:
            return {"data": self.songs}
        return {"data": [s for s in self.songs if q.lower() == f"платина {s['title']}".lower()]}


@pytest.mark.parametrize("q", ["платина на красном", "платина - на красном (Диана)", "на красном платина"])
def test_a_misremembered_title_is_guessed(q):
    assert [c.title for c in CanonResolver(FakeDeezer()).guess(q)] == ["На грязном (Диана)"]


@pytest.mark.parametrize("q", ["платина", "платина бандана", "платина совсем другое", "кто-то на красном"])
def test_no_guess_without_a_reason(q):
    assert CanonResolver(FakeDeezer()).guess(q) == []
