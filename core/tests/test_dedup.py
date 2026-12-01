from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.db.models import Track
from hearth.library.dedup import canon_artists, name_key
from hearth.library.scanner import scan

from .conftest import make_mp3


def test_name_key_and_canon():
    assert name_key("Superior.Cat.Proteus") == name_key("SUPERIOR CAT PROTEUS")
    assert name_key("Lxner") == name_key("LXNER")
    assert canon_artists(None, "u", ["drowsyy", "Hariki", "DROWSYY"], {}) == ["drowsyy", "Hariki"]
    assert canon_artists(None, "u", ["lxner", "X"], {"lxner": "LXNER"}) == ["LXNER", "X"]


def test_artist_merge_and_alias_applies_to_new_imports(app, tmp_path):
    make_mp3(tmp_path / "s/a.mp3", "One", "Lxner", "A1", 300)
    make_mp3(tmp_path / "s/b.mp3", "Two", "LXNER", "A2", 400)
    scan(app, tmp_path / "s")
    c = TestClient(create_app(app))
    groups = c.get("/dedup").json()["artists"]
    assert len(groups) == 1 and {v["name"] for v in groups[0]["variants"]} == {"Lxner", "LXNER"}
    c.put("/favorites/artist", json={"key": "Lxner", "name": "Lxner", "value": 1})
    r = c.post("/dedup/artists/merge", json=[{"key": groups[0]["key"], "name": "LXNER"}])
    assert r.status_code == 200
    d = c.get("/dedup").json()
    assert d["artists"] == [] and d["aliases"][0]["name"] == "LXNER" and d["aliases"][0]["variants"] == ["Lxner"]
    assert {a for t in c.get("/library/tracks").json() for a in t["artists"]} == {"LXNER"}
    # a later import with the old spelling is written in the chosen one
    make_mp3(tmp_path / "s2/c.mp3", "Three", "lxner", "A3", 500)
    scan(app, tmp_path / "s2")
    assert {a for t in c.get("/library/tracks").json() for a in t["artists"]} == {"LXNER"}
    # dismissed groups do not come back
    make_mp3(tmp_path / "s3/d.mp3", "Four", "Dora", "A4", 600)
    make_mp3(tmp_path / "s3/e.mp3", "Five", "DORA", "A5", 700)
    scan(app, tmp_path / "s3")
    g = c.get("/dedup").json()["artists"]
    assert len(g) == 1
    c.post("/dedup/ignore", json={"kind": "artist", "key": g[0]["key"]})
    assert c.get("/dedup").json()["artists"] == []


def test_track_merge_moves_likes_and_playlists(app, tmp_path):
    make_mp3(tmp_path / "s/a.mp3", "Song", "Art", "Alb", 300, secs=4)
    make_mp3(tmp_path / "s/b.mp3", "song", "ART", "Alb", 301, secs=4)  # another file of the same song
    make_mp3(tmp_path / "s/c.mp3", "Song", "Art", "Other", 302, secs=9)  # different edit: 5 s longer
    scan(app, tmp_path / "s")
    c = TestClient(create_app(app))
    groups = c.get("/dedup").json()["tracks"]
    assert len(groups) == 1 and len(groups[0]["tracks"]) == 2
    keep = groups[0]["keep"]
    drop = next(t["id"] for t in groups[0]["tracks"] if t["id"] != keep)
    c.put(f"/likes/{drop}", json={"value": 1})
    pid = c.post("/playlists", json={"name": "P"}).json()["id"]
    c.post(f"/playlists/{pid}/items", json={"track_ids": [drop]})
    assert c.post("/dedup/tracks/merge", json=[{"keep": keep, "drop": [drop]}]).status_code == 200
    tracks = {t["id"]: t for t in c.get("/library/tracks").json()}
    assert drop not in tracks and tracks[keep]["liked"] == 1 and len(tracks) == 2
    assert [i["id"] for i in c.get(f"/playlists/{pid}").json()["items"]] == [keep]
    assert c.get("/dedup").json()["tracks"] == []
    with app.db.session() as s:
        assert s.get(Track, drop).deleted


def test_album_only_spelling_is_not_offered(app, tmp_path):
    from hearth.db.models import Album
    from hearth.library.dedup import artist_groups

    make_mp3(tmp_path / "s/a.mp3", "One", "WENARO", "A1", 300)
    scan(app, tmp_path / "s")
    with app.db.session() as s:
        alb = s.query(Album).one()
        app.writer(s).update(alb, artists_json=["Wenaro"])
        s.flush()
        assert artist_groups(s, app.user_id) == []


def test_artist_cover_prefers_solo_tracks(app, tmp_path):
    from hearth.library.dedup import artist_covers, name_key
    from hearth.library.scanner import find_or_create_album

    make_mp3(tmp_path / "s/a.mp3", "Feat1", "Other", "Collab", 300)
    make_mp3(tmp_path / "s/b.mp3", "Feat2", "Other", "Collab", 400)
    make_mp3(tmp_path / "s/c.mp3", "Solo", "Me", "Mine", 500)
    scan(app, tmp_path / "s")
    with app.db.session() as s:
        w = app.writer(s)
        for t in s.query(Track):
            if t.title.startswith("Feat"):
                w.update(t, artists_json=["Other", "Me"])
        for title, cover in (("Collab", "c-collab"), ("Mine", "c-mine")):
            w.update(find_or_create_album(s, w, app.user_id, title, ["Other" if title == "Collab" else "Me"], None),
                     cover_file_hash=cover)
        s.flush()
        cov = artist_covers(s, app.user_id)
        assert cov[name_key("Me")] == "c-mine"  # 2 feats on Collab, but the solo track wins
        assert cov[name_key("Other")] == "c-collab"  # no solo tracks: falls back to any


def test_same_named_albums_are_offered_and_merged(app, tmp_path):
    from hearth.db.models import Album
    from hearth.library.dedup import album_groups, merge_albums

    make_mp3(tmp_path / "s/a.mp3", "A", "Art", "melancholia 2 - EP", 300)
    make_mp3(tmp_path / "s/b.mp3", "B", "Art", "Melancholia 2", 400)
    make_mp3(tmp_path / "s/c.mp3", "C", "Art", "melancholia 2", 500)  # same title, scanner already joins it
    make_mp3(tmp_path / "s/d.mp3", "Intro", "Other", "Intro", 600)
    make_mp3(tmp_path / "s/e.mp3", "Intro", "Someone", "intro", 700)  # same name, different artist: not offered
    scan(app, tmp_path / "s")
    with app.db.session() as s:
        g = album_groups(s, app.user_id)
        assert len(g) == 1 and len(g[0]["albums"]) == 2
        merge_albums(s, app.writer(s), app.user_id, g[0]["target"], [a["id"] for a in g[0]["albums"][1:]])
        s.flush()
        assert album_groups(s, app.user_id) == []
        live = [a for a in s.query(Album).filter(Album.deleted.is_(False)) if "elancholia" in a.title]
        assert len(live) == 1 and s.query(Track).filter(Track.album_id == live[0].id).count() == 3


def test_delete_track_removes_file_and_empty_album_and_missing_check(app, tmp_path):
    from hearth.db.models import Album, File

    make_mp3(tmp_path / "s/a.mp3", "Wrong", "Art", "Only", 300)
    make_mp3(tmp_path / "s/b.mp3", "Gone", "Art", "Other", 400)
    scan(app, tmp_path / "s")
    c = TestClient(create_app(app, start_workers=False))
    ids = {t["title"]: t["id"] for t in c.get("/library/tracks").json()}
    with app.db.session() as s:
        rel = s.get(File, s.get(Track, ids["Wrong"]).file_hash).path_rel
    c.delete(f"/tracks/{ids['Wrong']}")
    with app.db.session() as s:
        assert not (app.cfg.lib_root / rel).exists()
        assert [a.title for a in s.query(Album).filter(Album.deleted.is_(False))] == ["Other"]
    (tmp_path / "s/b.mp3").unlink()  # the user deleted the original from the music folder
    miss = c.get("/library/missing").json()
    assert [m["title"] for m in miss] == ["Gone"] and "папки" in miss[0]["reason"]
    c.post("/library/remove", json={"ids": [ids["Gone"]]})
    assert c.get("/library/tracks").json() == [] and c.get("/library/missing").json() == []
