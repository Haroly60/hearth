"""«Поиск» → «Видео с YouTube» (owner 2026-12-17): plain YouTube uploads, added by their exact link."""

from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.db.models import IngestItem
from hearth.ingest.sources import youtube

CARD = {"id": "lUD2l3nErU0", "title": "CHILL", "artists": ["GONE.Fludd"], "uploader": "щас дослушаю",
        "duration_ms": 128000, "url": "https://www.youtube.com/watch?v=lUD2l3nErU0", "cover": "x"}


def test_videos_are_found_and_added_by_their_link(app, monkeypatch):
    monkeypatch.setattr(youtube.YouTubeMusic, "available", lambda self: True)
    monkeypatch.setattr(youtube.YouTubeMusic, "search_videos", lambda self, q, limit=8: [dict(CARD)])
    c = TestClient(create_app(app, start_workers=False))
    r = c.get("/yt/tracks", params={"q": "gone.fludd chill"}).json()
    assert r["error"] is None and r["items"][0]["id"] == CARD["id"] and r["items"][0]["track_id"] is None
    iid = c.post("/yt/track/add", json=CARD).json()["id"]
    with app.db.session() as s:
        extra = s.get(IngestItem, iid).canon_json["extra"]
    assert extra["yt_id"] == CARD["id"] and extra["direct"] == {"source": "youtube", "id": CARD["id"], "url": CARD["url"]}
    assert c.post("/yt/track/add", json={**CARD, "id": "x/../y"}).status_code == 400


def test_a_refusal_is_said_not_shown_as_nothing_found(app, monkeypatch):
    monkeypatch.setattr(youtube.YouTubeMusic, "available", lambda self: False)
    r = TestClient(create_app(app, start_workers=False)).get("/yt/tracks", params={"q": "chill"}).json()
    assert r["items"] == [] and r["error"]


def test_the_video_title_and_its_channel_as_the_author(monkeypatch):
    # owner 2026-12-18: «Рядом С Тобой - Gone.Fludd (cover)» by cherilady was split into artist / title
    entry = {"id": "abcdefgh123", "title": "Рядом С Тобой - Gone.Fludd (cover)", "channel": "cherilady", "duration": 150}

    class Ydl:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def extract_info(self, url, download=False):
            return {"entries": [entry]}

    monkeypatch.setattr(youtube.YouTubeMusic, "_ydl", lambda self, **o: Ydl())
    got = youtube.YouTubeMusic().search_videos("рядом с тобой cover")
    assert got[0]["title"] == "Рядом С Тобой - Gone.Fludd (cover)" and got[0]["artists"] == ["cherilady"]


def test_listen_goes_to_the_cache_and_says_a_failure(app, monkeypatch):
    c = TestClient(create_app(app, start_workers=False))
    assert c.post("/yt/listen", json=CARD).json()["status"] == "loading"
    assert c.post("/yt/listen", json=CARD).json()["status"] == "loading"  # asked again: not a second download
    with app.db.session() as s:
        its = s.query(IngestItem).all()
        assert len(its) == 1 and its[0].origin == "listen" and its[0].canon_json["extra"]["yt_id"] == CARD["id"]
        its[0].status, its[0].reasons_json = "not_found", ["не скачалось: not a bot"]
        s.commit()
    r = c.post("/yt/listen", json=CARD).json()
    assert r["status"] == "failed" and "not a bot" in r["reason"]
    assert c.post("/yt/listen", json={**CARD, "again": True}).json()["status"] == "loading"
