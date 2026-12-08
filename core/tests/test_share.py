"""2026-12-08: «Поделиться» — a link and a file for a messenger."""

import base64
import io
import json
import time
import zipfile
import zlib

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from hearth import share, shared
from hearth.api.app import create_app
from hearth.config import Config
from hearth.context import App
from hearth.db.models import Album, IngestItem, Track
from hearth.ingest.pipeline import Ingest, new_item
from hearth.library.covers import store_cover
from hearth.library.scanner import scan
from hearth.metadata.matcher import Matcher
from hearth.metadata.sources import Candidate, Deezer
from tests.conftest import make_mp3


@pytest.fixture
def mine(app, tmp_path):
    for i, t in enumerate(["Один", "Two"], 1):
        make_mp3(tmp_path / "src" / f"{i}.mp3", t, "Art", "Alb", freq=300 + 200 * i, track=i)
    scan(app, tmp_path / "src")
    buf = io.BytesIO()
    Image.new("RGB", (40, 40), "red").save(buf, "PNG")
    with app.db.session() as s:
        w = app.writer(s)
        w.update(s.query(Album).one(), cover_file_hash=store_cover(s, w, app.cfg.covers_dir, buf.getvalue(), "t").hash)
        ids = {t.title: t.id for t in s.query(Track).all()}
    return app, ids


@pytest.fixture
def friend(tmp_path):
    return App(Config(data_dir=tmp_path / "friend"))


def came_from(app, tid, **cand):
    iid = new_item(app, "q")
    with app.db.session() as s:
        it = s.get(IngestItem, iid)
        it.status, it.track_id, it.candidate_json = "done", tid, cand


def code(obj) -> str:
    return "hearth:1:" + base64.urlsafe_b64encode(zlib.compress(json.dumps(obj).encode())).decode().rstrip("=")


def wait(ok, n=100):
    for _ in range(n):
        if ok():
            return
        time.sleep(0.05)
    raise AssertionError("not in time")


@pytest.fixture
def api(friend, monkeypatch):
    """the friend's Core; Deezer knows every number but those ending in 001"""
    monkeypatch.setattr(Deezer, "track", lambda self, i, fresh=False: None if i.endswith("001") else Candidate(
        source="deezer", source_id=i, title=f"N{i[-3:]}", artists=["Who"], duration_ms=1, album="A", cover_url="https://c/1000x1000-0.jpg"))
    monkeypatch.setattr(Matcher, "enrich", lambda *a, **k: None)
    with TestClient(create_app(friend, start_workers=False)) as c:
        yield c


def test_link_there_and_back(mine, friend, api):
    app, ids = mine
    came_from(app, ids["Two"], source="youtube", id="abcdefghijk", url="https://evil.test/")
    [text] = share.make_link(app, [ids["Two"], ids["Один"]], "Alb", "album")
    assert text.startswith("Alb\n") and len(text) < 600
    lid = api.post("/shared", json={"text": text.replace("\n", "")}).json()["id"]  # a one-line field eats the line breaks
    got = api.get(f"/shared/{lid}").json()
    assert (got["name"], got["kind"]) == ("Alb", "album")
    assert [(t["title"], t["artists"], t["in_library"]) for t in got["tracks"]] == [("Two", ["Art"], False), ("Один", ["Art"], False)]
    assert api.post("/shared", json={"text": text}).json()["id"] == lid and len(api.get("/shared").json()) == 1  # pasted again
    assert api.post(f"/shared/{lid}/add", json={}).json() == {"playlist_id": None}  # an album is not a playlist
    wait(lambda: not api.get(f"/shared/{lid}").json()["adding"])
    with friend.db.session() as s:
        a, b = (it.canon_json for it in s.query(IngestItem).order_by(IngestItem.id))
    assert a["extra"]["prefer"]["url"] == "https://music.youtube.com/watch?v=abcdefghijk" and a["album"] == "Alb"
    assert "prefer" not in b["extra"]  # from the disk: it is searched
    assert [t["status"] for t in api.get(f"/shared/{lid}").json()["tracks"]] == ["queued", "queued"]
    api.delete(f"/shared/{lid}")
    assert api.get("/shared").json() == [] and api.get(f"/shared/{lid}").status_code == 404
    lid = shared.open_link(app, text)
    with app.db.session() as s:
        assert all(t["in_library"] and t["track"] for t in shared.view(app, s, shared.load(app, lid))["tracks"])


def test_a_cut_or_foreign_link_says_so(mine, api):
    app, ids = mine
    [text] = share.make_link(app, list(ids.values()), "")
    for bad in (text[:-8], "hearth:1:AAAA", "nothing", code([]), code(["x", []]), code(["x", [["only title"]]]), code(["x", [None]]),
                code(["x", [["t", ["a"], "long", 0, 0, None, 0, 0, 0]]]), code({"a": 1})):
        assert api.post("/shared", json={"text": bad}).status_code == 400
    assert api.get("/shared").json() == []


@pytest.mark.parametrize("v", [["y", "../../x"], ["y", "https://a.b"], ["s", "1", "../x"], ["s", "1", "a/b/../../c"], ["s", "x", "a/b"],
                               ["h", "1", "evil.com/?dl", "x"], ["h", "1", "dl1", "a/../b"], ["z", "1"], "y", [1, 2], ["y"], ["h", "../1", "dl1", "x"]])
def test_only_known_addresses_come_out_of_a_link(v):
    assert share._candidate(v, "t", ["a"], 1) is None


def test_good_addresses():
    assert share._candidate(["s", "12", "who/song"], "t", ["a"], 1)["url"] == "https://soundcloud.com/who/song"
    assert share._candidate(["h", "12", "dl3s4", "aHR0=="], "t", ["a"], 1)["url"] == "https://dl3s4.hitparad.fm/aHR0=="


def test_the_friends_version_first_unless_its_length_is_another(mine, friend, tmp_path, monkeypatch):
    app, ids = mine
    came_from(app, ids["Two"], source="youtube", id="abcdefghijk")
    [text] = share.make_link(app, [ids["Two"]], "")
    f = make_mp3(tmp_path / "dl.mp3", "x", "y", freq=700)

    class Src:
        def download(self, c, dest):
            return f
    ing = Ingest(friend, sources=[])
    monkeypatch.setattr(ing, "_source", lambda name: Src())
    with_len = share._candidate(["y", "abcdefghijk"], "Two", ["Art"], 3000)
    from hearth.ingest.canon import Canon
    c = Canon("Two", ["Art"], duration_ms=3000, extra={"prefer": with_len, "shared": True})
    assert ing._chosen(c, with_len, tmp_path / "w").staged == f
    assert ing._chosen(c, {**with_len, "duration_ms": 60_000}, tmp_path / "w").staged is None
    assert share.read_link(text)[0].songs[0].version == ["y", "abcdefghijk"]


def test_file_there_and_back(mine, friend, api, tmp_path):
    app, ids = mine
    r = share.make_file(app, [*ids.values(), "gone"], "Mix", tmp_path / "Mix", "playlist")
    p = tmp_path / "Mix.hearth"
    assert (r["path"], r["tracks"], r["missing"]) == (str(p), 2, 1) and not list(tmp_path.glob("*.part"))
    lid = api.post("/shared", json={"path": str(p)}).json()["id"]
    got = api.get(f"/shared/{lid}").json()
    assert [t["title"] for t in got["tracks"]] == ["Один", "Two"] and got["file"]
    assert api.get(got["tracks"][0]["cover"]).headers["content-type"] == "image/jpeg"
    # one track plays out of the file, the library stays empty
    keys = [t["deezer_id"] for t in got["tracks"]]
    a, b = api.post("/listen/prepare", json={"deezer_ids": keys, "source": "shared", "album_id": lid}).json()
    assert a["status"] == "ready" and a["track"]["preview"] and a["track"]["title"] == "Один" and b["status"] == "queued"
    assert api.post("/listen/prepare", json={"deezer_ids": keys, "source": "shared", "album_id": lid}).json()[1]["status"] == "ready"
    assert api.get("/library/tracks").json() == []
    # «Добавить к себе»: the tracks and the same playlist
    pid = api.post(f"/shared/{lid}/add", json={}).json()["playlist_id"]
    wait(lambda: not api.get(f"/shared/{lid}").json()["adding"])
    assert [t["title"] for t in api.get(f"/playlists/{pid}").json()["items"]] == ["Один", "Two"]
    assert all(t["in_library"] for t in api.get(f"/shared/{lid}").json()["tracks"])
    assert api.post(f"/shared/{lid}/add", json={}).json()["playlist_id"] == pid and len(api.get("/playlists").json()) == 1
    with friend.db.session() as s:
        al = s.query(Album).filter(Album.deleted.is_(False)).one()
        assert al.title == "Alb" and al.cover_file_hash and {(t.title, t.track_no) for t in s.query(Track)} == {("Один", 1), ("Two", 2)}
        assert s.query(IngestItem).count() == 0
    assert not list(friend.cfg.staging_dir.glob("share-*"))


def test_the_file_is_gone_the_track_is_searched(mine, friend, api, tmp_path):
    app, ids = mine
    share.make_file(app, list(ids.values()), "Mix", tmp_path / "m.hearth", "playlist")
    lid = api.post("/shared", json={"path": str(tmp_path / "m.hearth")}).json()["id"]
    (tmp_path / "m.hearth").unlink()
    k = api.get(f"/shared/{lid}").json()["tracks"][0]["deezer_id"]
    assert api.post("/listen/prepare", json={"deezer_ids": [k], "source": "shared", "album_id": lid}).json()[0]["status"] == "queued"
    with friend.db.session() as s:
        assert s.query(IngestItem).one().canon_json["extra"]["listen_dz"] == k


def test_tracks_take_their_places_in_the_playlist_in_any_order(mine, friend, api, tmp_path):
    app, ids = mine
    [text] = share.make_link(app, list(ids.values()), "Mix", "playlist")
    lid = api.post("/shared", json={"text": text}).json()["id"]
    pid = api.post(f"/shared/{lid}/add", json={}).json()["playlist_id"]
    wait(lambda: not api.get(f"/shared/{lid}").json()["adding"])
    ing = Ingest(friend, sources=[])
    with friend.db.session() as s:
        its = [it.id for it in s.query(IngestItem).order_by(IngestItem.id)]
    for n, iid in reversed(list(enumerate(its))):  # the last one came first
        f = make_mp3(tmp_path / "w" / str(n) / "x" / "a.mp3", "x", "y", freq=900 + n * 100)
        with friend.db.session() as s:
            it = s.get(IngestItem, iid)
            it.staged_path, it.score, it.candidate_json = str(f), 1.0, {}
        assert ing.accept(iid).status == "done"
    assert [t["title"] for t in api.get(f"/playlists/{pid}").json()["items"]] == ["Один", "Two"]


def test_a_bad_file_says_so(mine, api, tmp_path):
    app, ids = mine
    share.make_file(app, list(ids.values()), "", tmp_path / "ok.hearth")
    p = tmp_path / "bad.hearth"
    p.write_bytes((tmp_path / "ok.hearth").read_bytes()[:-200])
    with pytest.raises(share.ShareError):
        share.read_file(p)
    with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as z:  # packed: not ours
        z.writestr("hearth.json", "{}")
    with pytest.raises(share.ShareError):
        share.read_file(p)
    with zipfile.ZipFile(tmp_path / "ok.hearth") as z:
        d = json.loads(z.read("hearth.json"))
    d["tracks"][0]["ext"] = "../x"
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("hearth.json", json.dumps(d))
    with pytest.raises(share.ShareError):
        share.read_file(p)
    assert api.post("/shared", json={"path": str(tmp_path / "none.hearth")}).status_code == 400


def many(app, n, first=3_000_000_000):
    """n songs with a Deezer id, every third with a known version; the last one is not on Deezer"""
    with app.db.session() as s:
        f, w, ids = s.query(Track).first().file_hash, app.writer(s), []
        for i in range(n):
            ids.append(f"t{i}")
            w.create(Track, id=f"t{i}", user_id=app.user_id, file_hash=f, title=f"Song {i}", artists_json=[f"Who {i}"], duration_ms=200_000 + i * 1000,
                     deezer_id=first + i if i < n - 1 else None, added_at=1)
    for i in range(0, n, 3):
        v = [{"source": "youtube", "id": f"-_{i:09}"[:10] + "A"}, {"source": "soundcloud", "id": str(i), "url": f"https://soundcloud.com/who/s{i}"}][i % 2]
        came_from(app, ids[i], **v)
    return ids


def test_a_long_list_goes_as_numbers_in_a_few_messages(mine, friend, api):
    app, _ = mine
    parts = share.make_link(app, many(app, 900), "Big", "playlist")
    assert 2 <= len(parts) <= 5 and all(len(p) <= share.MAX_TEXT for p in parts) and f"часть 2 из {len(parts)}" in parts[1]
    assert not any("_" in p for p in parts)  # __italics__
    links = share.read_link("".join(parts).replace("\n", ""))  # together, in a one-line field
    songs = [x for li in links for x in li.songs]
    assert len(songs) == 900 and len({li.id for li in links}) == 1
    by = {x.deezer_id: x for x in songs}
    assert by[3_000_000_000].version == ["y", "-_00000000A"] and by[3_000_000_003].version == ["s", "3", "who/s3"]
    assert by[3_000_000_001].version is None and by[3_000_000_001].duration_ms == 201_000 and by[None].title == "Song 899"

    # one by one, not in order: one list
    last = api.post("/shared", json={"text": parts[-1]}).json()["id"]
    assert api.get(f"/shared/{last}").json()["missing_parts"] == list(range(1, len(parts)))
    assert {api.post("/shared", json={"text": p}).json()["id"] for p in parts[:-1]} == {last}
    # a track plays before the names are here
    k = next(iter(shared.load(friend, last).items()))
    assert api.post("/listen/prepare", json={"deezer_ids": [k], "source": "shared", "album_id": last}).json()[0]["status"] == "queued"
    with friend.db.session() as s:
        c = s.query(IngestItem).one().canon_json
    assert c["title"] == "N000" and c["duration_ms"] == 200_000 and c["extra"]["prefer"]["id"] == "-_00000000A"

    def ready():
        d = api.get(f"/shared/{last}").json()
        return not d["unnamed"] and not d["filling"]
    wait(ready, 400)
    got = api.get(f"/shared/{last}").json()
    assert not got["missing_parts"] and [t["position"] for t in got["tracks"]] == list(range(1, 901))
    assert (got["tracks"][0]["title"], got["tracks"][1]["gone"], got["tracks"][899]["title"]) == ("N000", True, "Song 899")
    assert got["covers"] == ["https://c/1000x1000-0.jpg"]


def test_a_lost_end_of_a_long_list_is_said(mine):
    app, _ = mine
    parts = share.make_link(app, many(app, 900), "Big")
    for bad in (parts[0][:-1], parts[0] + parts[1][:-40], parts[0][:500] + parts[0][520:]):
        with pytest.raises(share.ShareError):
            share.read_link(bad)


def test_deezer_silent_is_asked_again(mine, friend, api, monkeypatch):
    good = Deezer.track

    def down(*a, **k):
        raise httpx.ConnectError("x")
    monkeypatch.setattr(Deezer, "track", down)
    lid = api.post("/shared", json={"text": share.make_link(mine[0], many(mine[0], 900), "")[0]}).json()["id"]
    api.get(f"/shared/{lid}")
    wait(lambda: api.get(f"/shared/{lid}").json()["silent"])
    monkeypatch.setattr(Deezer, "track", good)
    monkeypatch.setattr(shared, "RETRY_S", 0)
    wait(lambda: not (d := api.get(f"/shared/{lid}").json())["silent"] and not d["unnamed"], 400)


def test_places_are_in_order():
    keys = [shared._place(i) for i in range(1, 4000)]
    assert keys == sorted(set(keys))


def test_links_of_the_first_day_still_open():
    assert share.read_link(code(["x", [["t", ["a"], 3, 0, 5, None, 0, 0, ["y", "abcdefghijk"]]]]))[0].songs[0].version == ["y", "abcdefghijk"]
