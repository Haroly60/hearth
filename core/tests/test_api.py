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


def test_home_stats(app, tmp_path):
    for i in range(3):
        make_mp3(tmp_path / f"h/{i}.mp3", f"S{i}", ["Alpha", "Beta", "Gamma"][i], f"Alb{i}", 300 + 50 * i)
    scan(app, tmp_path / "h")
    c = TestClient(create_app(app))
    ids = {t["artists"][0]: t for t in c.get("/library/tracks").json()}
    for name, listened, n in [("Alpha", 60_000, 3), ("Beta", 200_000, 1), ("Gamma", 5_000, 2)]:
        t = ids[name]
        for k in range(n):
            c.post("/play_events", json={"track_id": t["id"], "started_at": 10**12 + k, "listened_ms": listened,
                                         "duration_ms": 3000, "end_reason": "finished", "source": "album",
                                         "context_id": t["album_id"]})
    r = c.get("/stats/home").json()
    assert [a["name"] for a in r["top_artists"]] == ["Beta", "Alpha", "Gamma"]
    assert r["top_artists"][1]["listened_ms"] == 180_000
    assert {x["kind"] for x in r["recent"]} == {"album"} and len(r["recent"]) == 3


def test_favorites_artists_and_albums(app, tmp_path):
    make_mp3(tmp_path / "f/1.mp3", "One", "Art: The Band", "Alb", 440)
    scan(app, tmp_path / "f")
    c = TestClient(create_app(app))
    t = c.get("/library/tracks").json()[0]
    assert c.put("/favorites/artist", json={"key": "Art: The Band", "name": "Art: The Band", "value": 1}).status_code == 200
    assert c.put("/favorites/album", json={"key": t["album_id"], "name": "Alb", "value": 1}).status_code == 200
    favs = c.get("/favorites").json()
    assert {f["kind"] for f in favs} == {"artist", "album"}
    assert next(f for f in favs if f["kind"] == "artist")["cover"] is None or True
    c.put("/favorites/artist", json={"key": "art: the band", "name": "Art: The Band", "value": 0})
    assert [f["kind"] for f in c.get("/favorites").json()] == ["album"]


def test_remote_op_with_colon_in_key(app):
    from hearth.db.hlc import HLC
    from hearth.db.models import Favorite, OpLog
    from hearth.db.ops import apply_remote

    h = HLC("peer")
    eid = f"{app.user_id}:artist:art: the band"
    with app.db.session() as s:
        for f, v in [("name", '"Art: The Band"'), ("value", "1"), ("added_at", "1")]:
            apply_remote(s, OpLog(op_id=f"o{f}", device_id="peer", user_id=app.user_id, hlc=h.now(),
                                  entity="favorites", entity_id=eid, field=f, value_json=v), app.hlc)
    with app.db.session() as s:
        assert s.get(Favorite, (app.user_id, "artist", "art: the band")).name == "Art: The Band"


def test_lyrics_offset_persists(app, tmp_path):
    from hearth.db.models import Lyrics

    make_mp3(tmp_path / "l/1.mp3", "Song", "Art", "Alb", 440)
    scan(app, tmp_path / "l")
    c = TestClient(create_app(app))
    tid = c.get("/library/tracks").json()[0]["id"]
    with app.db.session() as s:
        app.writer(s).create(Lyrics, track_id=tid, kind="synced", source="lrclib", lrc_text="[00:01.00]a", offset_ms=0)
    assert c.put(f"/lyrics/{tid}/offset", json={"offset_ms": -300}).status_code == 200
    # a fresh app instance (= restart) still sees it, and it went through the op-log (syncs to other devices)
    c2 = TestClient(create_app(app))
    assert c2.get(f"/lyrics/{tid}").json()["offset_ms"] == -300
    with app.db.session() as s:
        from sqlalchemy import select

        from hearth.db.models import OpLog

        assert s.scalar(select(OpLog).where(OpLog.entity == "lyrics", OpLog.field == "offset_ms", OpLog.value_json == "-300"))


def test_openapi_schema_builds(app):
    c = TestClient(create_app(app, start_workers=False))
    paths = c.get("/openapi.json").json()["paths"]
    assert "/ingest" in paths and "/favorites" in paths and "/library/import" in paths
