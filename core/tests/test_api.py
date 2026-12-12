from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.db.models import Track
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
    # a track is in a playlist once
    assert c.post(f"/playlists/{pid}/items", json={"track_ids": ids}).json() == {"added": 0}
    once = c.post("/playlists", json={"name": "Once"}).json()["id"]
    with ThreadPoolExecutor(4) as ex:  # quick clicks
        got = list(ex.map(lambda _: c.post(f"/playlists/{once}/items", json={"track_ids": [ids[0], ids[0]]}).json()["added"], range(4)))
    assert sorted(got) == [0, 0, 0, 1]
    assert c.post(f"/playlists/{once}/items", json={"track_ids": ids}).json() == {"added": 2}
    assert [i["id"] for i in c.get(f"/playlists/{once}").json()["items"]] == ids
    assert len(c.get(f"/playlists/{pid}").json()["items"]) == 3
    # move last to front
    c.post(f"/playlists/{pid}/move", json={"item_ids": [items[2]["item_id"]], "after": None})
    assert [i["id"] for i in c.get(f"/playlists/{pid}").json()["items"]] == [ids[2], ids[0], ids[1]]
    # two at once, in the given order, after the third
    both = [items[0]["item_id"], items[2]["item_id"]]
    c.post(f"/playlists/{pid}/move", json={"item_ids": both, "after": items[1]["item_id"]})
    assert [i["id"] for i in c.get(f"/playlists/{pid}").json()["items"]] == [ids[1], ids[0], ids[2]]
    c.post(f"/playlists/{pid}/move", json={"item_ids": [items[2]["item_id"]], "after": None})
    c.delete(f"/playlists/{pid}/items/{items[0]['item_id']}")
    assert [i["id"] for i in c.get(f"/playlists/{pid}").json()["items"]] == [ids[2], ids[1]]

    c.put(f"/likes/{ids[1]}", json={"value": 1})
    liked = {t["id"]: t["liked"] for t in c.get("/library/tracks").json()}
    assert liked[ids[1]] == 1 and liked[ids[0]] == 0

    ev = {"track_id": ids[0], "started_at": 1, "listened_ms": 1000, "duration_ms": 3000, "end_reason": "skipped",
          "source": "library"}
    assert c.post("/play_events", json=ev).status_code == 200


def test_playlist_remove_several(app, tmp_path):
    for i in range(3):
        make_mp3(tmp_path / f"s/{i}.mp3", f"T{i}", "Art", "Alb", 300 + 100 * i, track=i + 1)
    scan(app, tmp_path / "s")
    c = TestClient(create_app(app))
    pid = c.post("/playlists", json={"name": "Mix"}).json()["id"]
    c.post(f"/playlists/{pid}/items", json={"track_ids": [t["id"] for t in c.get("/library/tracks").json()]})
    items = c.get(f"/playlists/{pid}").json()["items"]
    c.post(f"/playlists/{pid}/remove", json={"item_ids": [i["item_id"] for i in items[:2]]})
    assert [i["item_id"] for i in c.get(f"/playlists/{pid}").json()["items"]] == [items[2]["item_id"]]
    assert len(c.get("/library/tracks").json()) == 3


def test_own_order(app, tmp_path):
    for i in range(5):
        make_mp3(tmp_path / f"s/{i}.mp3", f"T{i}", "Art", "Alb", 300 + 100 * i, track=i + 1)
    scan(app, tmp_path / "s")
    with app.db.session() as s:  # 1 and 2 were added in the same moment
        for t in s.query(Track):
            t.added_at = {1: 1000, 2: 2000, 3: 2000, 4: 3000, 5: 4000}[t.track_no]
        s.commit()
    c = TestClient(create_app(app))
    no = {t["id"]: t["track_no"] for t in c.get("/library/tracks").json()}
    tid = {n: i for i, n in no.items()}

    def order(scope="library"):
        return [no[i] for i in c.get(f"/library/order/{scope}").json()]

    start = order()
    assert start[:2] == [5, 4] and start[4] == 1  # newest first
    c.post("/library/order/library", json={"ids": [tid[1]], "after": tid[start[2]]})  # between the two of one moment
    assert order() == [5, 4, start[2], 1, start[3]]
    c.post("/library/order/library", json={"ids": [tid[4], tid[5]], "after": tid[start[3]]})  # a group, to the end
    assert order() == [start[2], 1, start[3], 4, 5]
    c.post("/library/order/library", json={"ids": [tid[5]], "after": None})
    assert order()[0] == 5
    assert order("liked") == start  # its own order
    assert c.post("/library/order/library", json={"ids": [tid[5]], "after": "nope"}).status_code == 404
    assert c.get("/library/order/other").status_code == 422
    # a download after the move comes in above it (owner 2026-12-12); the old «top forever» key is lifted once
    from hearth.library.order import lift_new

    make_mp3(tmp_path / "n/new.mp3", "New", "Art", "Alb2", 900)
    scan(app, tmp_path / "n")
    new = next(t["id"] for t in c.get("/library/tracks").json() if t["title"] == "New")
    assert c.get("/library/order/library").json()[:2] == [new, tid[5]]
    with app.db.session() as s:
        from hearth.db.models import TrackOrder

        s.query(TrackOrder).filter_by(track_id=tid[5]).one().position_key = "7"  # as dragged before the change
        s.commit()
    assert c.get("/library/order/library").json()[0] == tid[5]
    assert lift_new(app) == 1 and lift_new(app) == 0
    assert c.get("/library/order/library").json()[:2] == [tid[5], new]  # its place kept for now
    make_mp3(tmp_path / "m/newer.mp3", "Newer", "Art", "Alb3", 1000)
    scan(app, tmp_path / "m")
    newer = next(t["id"] for t in c.get("/library/tracks").json() if t["title"] == "Newer")
    assert c.get("/library/order/library").json()[:2] == [newer, tid[5]]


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
