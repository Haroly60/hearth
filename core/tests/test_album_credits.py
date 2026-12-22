"""An album not in the library names everyone on a track (owner 2026-12-22): its tracklist knows the main artist only,
the page asks the full tracks afterwards."""
from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.metadata.http import ApiClient


def test_credits_name_everyone_and_skip_bad_ids(app, monkeypatch):
    asked = []

    def fake(self, url, params=None, cache=True, **k):
        asked.append(url)
        if url.endswith("/track/1"):
            return {"contributors": [{"name": "9mice"}, {"name": "Kai Angel"}]}
        return {"error": {"code": 800}}

    monkeypatch.setattr(ApiClient, "get_json", fake)
    c = TestClient(create_app(app, start_workers=False))
    got = c.get("/deezer/album/credits", params={"ids": "1,2,x"}).json()
    assert got == {"1": ["9mice", "Kai Angel"]}
    assert sorted(u.rsplit("/", 1)[1] for u in asked) == ["1", "2"]
