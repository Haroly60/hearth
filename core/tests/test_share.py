"""2026-12-08: «Поделиться» — a link and a file for a messenger."""

import base64
import io
import json
import zipfile
import zlib

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from hearth import share
from hearth.api.app import create_app
from hearth.config import Config
from hearth.context import App
from hearth.db.models import Album, IngestItem, Track
from hearth.ingest.pipeline import Ingest, new_item
from hearth.library.covers import store_cover
from hearth.library.scanner import scan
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


def test_link_there_and_back(mine, friend):
    app, ids = mine
    came_from(app, ids["Two"], source="youtube", id="abcdefghijk", url="https://evil.test/")
    text = share.make_link(app, [ids["Two"], ids["Один"]], "Alb")
    assert text.startswith("Alb\n") and len(text) < 600
    got = share.preview(friend, text.replace("\n", ""), None)  # a one-line field eats the line breaks
    assert got["name"] == "Alb" and [(t["title"], t["artists"], t["have"]) for t in got["tracks"]] == [("Two", ["Art"], False), ("Один", ["Art"], False)]
    assert share.take_link(friend, text) == 2
    with friend.db.session() as s:
        a, b = (it.canon_json for it in s.query(IngestItem).order_by(IngestItem.id))
    assert a["extra"]["prefer"]["url"] == "https://music.youtube.com/watch?v=abcdefghijk" and a["album"] == "Alb"
    assert "prefer" not in b["extra"]  # from the disk: it is searched
    assert all(t["have"] for t in share.preview(app, text, None)["tracks"]) and share.take_link(app, text) == 0


def test_a_cut_or_foreign_link_says_so(mine, friend):
    app, ids = mine
    text = share.make_link(app, list(ids.values()), "")
    for bad in (text[:-8], "hearth:1:AAAA", "nothing", code([]), code(["x", []]), code(["x", [["only title"]]]), code(["x", [None]]),
                code(["x" , [["t", ["a"], "long", 0, 0, None, 0, 0, 0]]]), code({"a": 1})):
        with pytest.raises(share.ShareError):
            share.read_link(bad)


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
    text = share.make_link(app, [ids["Two"]], "")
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
    assert share.read_link(text)[1][0].version == ["y", "abcdefghijk"]


def test_file_there_and_back(mine, friend, tmp_path):
    app, ids = mine
    r = share.make_file(app, [*ids.values(), "gone"], "Alb", tmp_path / "Alb")
    p = tmp_path / "Alb.hearth"
    assert (r["path"], r["tracks"], r["missing"]) == (str(p), 2, 1) and not list(tmp_path.glob("*.part"))
    c = TestClient(create_app(friend, start_workers=False))
    got = c.post("/share/open", json={"path": str(p)}).json()
    assert [t["title"] for t in got["tracks"]] == ["Один", "Two"] and got["size"] == p.stat().st_size
    from hearth.metadata.matcher import Matcher
    mp = pytest.MonkeyPatch()
    mp.setattr(Matcher, "enrich", lambda *a, **k: None)
    try:
        assert all(c.post("/share/take-file", json={"path": str(p), "index": i}).json()["track_id"] for i in (0, 1))
        assert c.post("/share/take-file", json={"path": str(p), "index": 0}).json() == {"track_id": None}  # not twice
    finally:
        mp.undo()
    with friend.db.session() as s:
        a = s.query(Album).filter(Album.deleted.is_(False)).one()
        assert a.title == "Alb" and a.cover_file_hash and {(t.title, t.track_no) for t in s.query(Track)} == {("Один", 1), ("Two", 2)}
    assert not list(friend.cfg.staging_dir.glob("share-*"))


def test_a_bad_file_says_so(mine, friend, tmp_path):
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
    assert TestClient(create_app(friend, start_workers=False)).post("/share/open", json={"path": str(tmp_path / "none.hearth")}).status_code == 400
