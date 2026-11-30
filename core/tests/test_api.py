from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.library.scanner import scan

from .conftest import make_mp3


def test_health(app):
    c = TestClient(create_app(app))
    r = c.get("/health").json()
    assert r["status"] == "ok" and r["user_id"] == app.user_id


def test_library_stream_playlists_likes(app, tmp_path):
    for i in range(3):
        make_mp3(tmp_path / f"s/{i}.mp3", f"T{i}", "Art", "Alb", 300 + 100 * i, track=i + 1)
    scan(app, tmp_path / "s")
    c = TestClient(create_app(app))
    tracks = c.get("/library/tracks").json()
    assert len(tracks) == 3
    ids = [t["id"] for t in sorted(tracks, key=lambda t: t["track_no"])]

    r = c.get(f"/stream/{ids[0]}", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100

    pid = c.post("/playlists", json={"name": "Mix"}).json()["id"]
    c.post(f"/playlists/{pid}/items", json={"track_ids": ids})
    items = c.get(f"/playlists/{pid}").json()["items"]
    assert [i["id"] for i in items] == ids
    # move last to front
    c.post(f"/playlists/{pid}/items/{items[2]['item_id']}/move", json={"to_index": 0})
    assert [i["id"] for i in c.get(f"/playlists/{pid}").json()["items"]] == [ids[2], ids[0], ids[1]]
    c.delete(f"/playlists/{pid}/items/{items[0]['item_id']}")
    assert [i["id"] for i in c.get(f"/playlists/{pid}").json()["items"]] == [ids[2], ids[1]]

    c.put(f"/likes/{ids[1]}", json={"value": 1})
    liked = {t["id"]: t["liked"] for t in c.get("/library/tracks").json()}
    assert liked[ids[1]] == 1 and liked[ids[0]] == 0

    ev = {"track_id": ids[0], "started_at": 1, "listened_ms": 1000, "duration_ms": 3000, "end_reason": "skipped",
          "source": "library"}
    assert c.post("/play_events", json=ev).status_code == 200
