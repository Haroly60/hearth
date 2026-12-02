from hearth.db.models import Lyrics, Track
from hearth.library.scanner import scan
from hearth.metadata.matcher import Matcher
from hearth.metadata.sources import NetEase, lrc_end_ms

from .conftest import make_mp3

LRC = "[00:00.00] 作词 : Someone\n[00:01.00]first line\n[00:02.50]second line"


class FakeApi:
    def __init__(self, songs, lrc=LRC):
        self.songs, self.lrc, self.calls = songs, lrc, []

    def get_json(self, url, params=None, cache=True):
        self.calls.append(url)
        if url.endswith("/search/get"):
            return {"result": {"songs": self.songs}}
        if url.endswith("/song/lyric"):
            return {"lrc": {"lyric": self.lrc}}
        return None  # LRCLIB: nothing


def song(name="Idol", artist="YOASOBI", dur=3000, sid=7):
    return {"id": sid, "name": name, "duration": dur, "artists": [{"name": artist}]}


def test_netease_strict_match():
    assert lrc_end_ms(LRC) == 2500
    r = NetEase(FakeApi([song()])).find("Idol", "YOASOBI", 3200)
    assert r["source"] == "netease" and "作词" not in r["syncedLyrics"] and "first line" in r["syncedLyrics"]
    assert NetEase(FakeApi([song(artist="法老")])).find("Idol", "YOASOBI", 3000) is None  # other artist
    assert NetEase(FakeApi([song(dur=9000)])).find("Idol", "YOASOBI", 3000) is None  # other version
    assert NetEase(FakeApi([song(name="Idol (Live)")])).find("Idol", "YOASOBI", 3000) is None
    assert NetEase(FakeApi([song()], lrc="[00:09.00]too long")).find("Idol", "YOASOBI", 3000) is None
    assert NetEase(FakeApi([song(name="Idol (feat. X)")])).find("Idol", "YOASOBI", 3000)  # feat. ignored


def test_enrich_falls_back_to_netease_and_remembers(app, tmp_path):
    make_mp3(tmp_path / "m/1.mp3", "Idol", "YOASOBI", "Idol")
    scan(app, tmp_path / "m")
    with app.db.session() as s:
        tid = s.query(Track).one().id
    m = Matcher(app)
    m.api = FakeApi([song()])
    from hearth.metadata.sources import LrcLib

    m.lrclib = LrcLib(m.api)
    m.enrich(tid)
    with app.db.session() as s:
        ly = s.get(Lyrics, tid)
        assert ly.kind == "synced" and ly.source == "netease"
    # switched off: LRCLIB only → «none» is stored and remembered
    app.cfg.lyrics_extra_sources = False
    with app.db.session() as s:
        s.delete(s.get(Lyrics, tid))
    m.enrich(tid)
    with app.db.session() as s:
        assert s.get(Lyrics, tid).kind == "none"
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app

    c = TestClient(create_app(app, start_workers=False))
    assert c.get(f"/lyrics/{tid}").json()["retry"] is False  # just checked
    assert c.patch("/settings", json={"lyrics_extra_sources": True}).json()["lyrics_extra_sources"] is True
