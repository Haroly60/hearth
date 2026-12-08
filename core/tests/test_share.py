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
    [text] = share.make_link(app, [ids["Two"], ids["Один"]], "Alb")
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
    [text] = share.make_link(app, list(ids.values()), "")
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


def test_a_long_list_goes_as_numbers_in_a_few_messages(mine, friend, monkeypatch):
    app, _ = mine
    ids = many(app, 900)
    parts = share.make_link(app, ids, "Big")
    assert 2 <= len(parts) <= 5 and all(len(p) <= share.MAX_TEXT for p in parts) and f"часть 2 из {len(parts)}" in parts[1]
    assert not any("_" in p for p in parts)  # __italics__
    name, songs = share.read_link("".join(reversed(parts)).replace("\n", ""))  # together, in a one-line field, in any order
    assert name == "Big" and len(songs) == 900
    assert sum(len(share.read_link(p)[1]) for p in parts) == 900  # and one by one
    by = {x.deezer_id: x for x in songs}
    assert by[3_000_000_000].version == ["y", "-_00000000A"] and by[3_000_000_003].version == ["s", "3", "who/s3"]
    assert by[3_000_000_001].version is None and by[3_000_000_001].duration_ms == 201_000 and by[None].title == "Song 899"

    from hearth.metadata.sources import Candidate, Deezer
    monkeypatch.setattr(Deezer, "track", lambda self, i, fresh=False: None if i.endswith("001") else Candidate(
        source="deezer", source_id=i, title=f"N{i[-3:]}", artists=["Who"], duration_ms=1, album="A"))
    c = TestClient(create_app(friend, start_workers=False))
    got = c.post("/share/open", json={"text": parts[0]}).json()["tracks"]
    assert got[0]["title"] == "" and len(got) > 250
    rows = c.post("/share/names", json={"text": parts[0], "index": 0}).json()
    assert len(rows) == 10 and rows[0]["title"] == "N000" and rows[1] is None
    n = share.take_link(friend, parts[0])
    with friend.db.session() as s:
        it = s.query(IngestItem).order_by(IngestItem.id).first().canon_json
    assert n == len(got) - 1 and it["title"] == "N000" and it["duration_ms"] == 200_000 and it["extra"]["prefer"]["id"] == "-_00000000A"


def test_a_lost_end_of_a_long_list_is_said(mine):
    app, _ = mine
    parts = share.make_link(app, many(app, 900), "Big")
    for bad in (parts[0][:-1], parts[0] + parts[1][:-40], parts[0][:500] + parts[0][520:]):
        with pytest.raises(share.ShareError):
            share.read_link(bad)


def test_deezer_silent_says_so(mine, friend, monkeypatch):
    import httpx

    from hearth.metadata.sources import Deezer

    def down(*a, **k):
        raise httpx.ConnectError("x")
    monkeypatch.setattr(Deezer, "track", down)
    with pytest.raises(share.ShareError, match="Deezer не отвечает"):
        share.take_link(friend, share.make_link(mine[0], many(mine[0], 900), "")[0])


def test_links_of_the_first_day_still_open():
    assert share.read_link(code(["x", [["t", ["a"], 3, 0, 5, None, 0, 0, ["y", "abcdefghijk"]]]]))[1][0].version == ["y", "abcdefghijk"]
