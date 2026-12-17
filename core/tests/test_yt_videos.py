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
