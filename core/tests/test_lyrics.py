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


def test_lrclib_search_needs_same_title_and_artist():
    """Funeral «last time» (126 s): LRCLIB has no such text; its fuzzy search for the shorter «last» gave
    «last night» (125 s) and the length alone let it through (2026-12-06, owner)."""
    from hearth.metadata.sources import LrcLib

    class Api:
        def get_json(self, url, params, cache=True):
            if url.endswith("/get"):
                return None
            return [{"artistName": "Funeral", "trackName": "last night", "duration": 125.0, "syncedLyrics": "[00:01.00]x"},
                    {"artistName": "LEX/Yung Curve/FUNERAL FANTASIES", "trackName": "Last Time", "duration": 126.0,
                     "syncedLyrics": "[00:01.00]y"},
                    {"artistName": "funeral, wubz", "trackName": "Last Time (feat. wubz)", "duration": 127.0,
                     "syncedLyrics": "[00:01.00]z"}]

    lr = LrcLib(Api())
    assert lr.find("last", "Funeral", None, 126000) is None
    assert lr.find("last time", "Funeral", None, 126000)["syncedLyrics"] == "[00:01.00]z"


def test_redo_drops_an_lrclib_text_no_longer_found(app, tmp_path):
    from fastapi.testclient import TestClient

    from hearth.api import library as lib
    from hearth.api.app import create_app

    make_mp3(tmp_path / "m/1.mp3", "last time", "Funeral", "last time")
    scan(app, tmp_path / "m")
    with app.db.session() as s:
        tid = s.query(Track).one().id
        app.writer(s).create(Lyrics, track_id=tid, kind="synced", source="lrclib", lrc_text="[00:01.00]last night",
                             offset_ms=0)
    app.cfg.lyrics_extra_sources = False
    c = TestClient(create_app(app, start_workers=False))
    old = lib.LYRICS_MATCH_AT
    lib.LYRICS_MATCH_AT = 2**62  # found before the stricter match
    try:
        assert c.get(f"/lyrics/{tid}").json()["retry"] is True
        m = Matcher(app)
        m.lrclib.find = lambda *a, **k: None  # the strict lookup finds nothing now
        m.enrich(tid, redo=True)
        with app.db.session() as s:
            assert s.get(Lyrics, tid).kind == "none" and s.get(Lyrics, tid).lrc_text == ""
        assert c.get(f"/lyrics/{tid}").json()["retry"] is False
    finally:
        lib.LYRICS_MATCH_AT = old


def test_cached_track_without_a_clock_is_rechecked(app, tmp_path, monkeypatch):
    """A «Поток» cache track is written without field clocks: its wrong LRCLIB text was never asked again."""
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app
    from hearth.db.models import FieldClock
    from hearth.metadata.sources import LrcLib

    make_mp3(tmp_path / "m/1.mp3", "last time", "Funeral", "last time")
    scan(app, tmp_path / "m")
    app.cfg.lyrics_extra_sources = False
    with app.db.session() as s:
        t = s.query(Track).one()
        tid, t.preview = t.id, True
        s.query(FieldClock).delete()
        app.local_writer(s).create(Lyrics, track_id=tid, kind="synced", source="lrclib",
                                   lrc_text="[00:01.00]last night", offset_ms=0)
    c = TestClient(create_app(app, start_workers=False))
    text = {"syncedLyrics": "[00:01.00]last night"}
    monkeypatch.setattr(LrcLib, "find", lambda *a, **k: text)
    assert c.get(f"/lyrics/{tid}").json()["retry"] is True
    assert c.post(f"/lyrics/{tid}/refetch?auto=1").json()["kind"] == "synced"  # confirmed: kept, not asked again
    assert c.get(f"/lyrics/{tid}").json()["retry"] is False
    monkeypatch.setattr(LrcLib, "find", lambda *a, **k: None)
    r = c.post(f"/lyrics/{tid}/refetch?auto=1").json()
    assert r["kind"] == "none" and r["text"] == ""
