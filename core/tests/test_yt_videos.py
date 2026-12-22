"""«Поиск» → «Видео с YouTube» (owner 2026-12-17): plain YouTube uploads, added by their exact link."""

from fastapi.testclient import TestClient

from hearth.api import listen
from hearth.api.app import create_app
from hearth.db.models import IngestItem
from hearth.ingest.sources import youtube

CARD = {"id": "lUD2l3nErU0", "title": "CHILL", "artists": ["GONE.Fludd"], "uploader": "щас дослушаю",
        "duration_ms": 128000, "url": "https://www.youtube.com/watch?v=lUD2l3nErU0", "cover": "x"}


def test_videos_are_found_and_added_by_their_link(app, monkeypatch):
    monkeypatch.setattr(youtube.YouTubeMusic, "available", lambda self: True)
    monkeypatch.setattr(youtube.YouTubeMusic, "search_videos", lambda self, q, limit=8: [dict(CARD)])
    c = TestClient(create_app(app, start_workers=False))
    r = c.get("/yt/tracks", params={"q": "gone.fludd chill"}).json()
    assert r["error"] is None and r["items"][0]["id"] == CARD["id"] and r["items"][0]["track_id"] is None
    iid = c.post("/yt/track/add", json=CARD).json()["id"]
    with app.db.session() as s:
        extra = s.get(IngestItem, iid).canon_json["extra"]
    assert extra["yt_id"] == CARD["id"] and extra["direct"] == {"source": "youtube", "id": CARD["id"], "url": CARD["url"]}
    assert c.post("/yt/track/add", json={**CARD, "id": "x/../y"}).status_code == 400


def test_a_refusal_is_said_not_shown_as_nothing_found(app, monkeypatch):
    def refuse(self, q, limit=8):
        raise youtube.YouTubeBlocked("YouTube временно не отдаёт музыку этому адресу")

    monkeypatch.setattr(youtube.YouTubeMusic, "search_videos", refuse)
    r = TestClient(create_app(app, start_workers=False)).get("/yt/tracks", params={"q": "chill"}).json()
    assert r["items"] == [] and "временно" in r["error"]


def test_the_video_title_and_its_channel_as_the_author(monkeypatch):
    # owner 2026-12-18: «Рядом С Тобой - Gone.Fludd (cover)» by cherilady was split into artist / title
    entry = {"id": "abcdefgh123", "title": "Рядом С Тобой - Gone.Fludd (cover)", "channel": "cherilady", "duration": 150}

    class Ydl:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def extract_info(self, url, download=False):
            return {"entries": [entry]}

    monkeypatch.setattr(youtube.YouTubeMusic, "_ydl", lambda self, **o: Ydl())
    got = youtube.YouTubeMusic().search_videos("рядом с тобой cover")
    assert got[0]["title"] == "Рядом С Тобой - Gone.Fludd (cover)" and got[0]["artists"] == ["cherilady"]


def test_listen_goes_to_the_cache_and_says_a_failure(app, monkeypatch):
    c = TestClient(create_app(app, start_workers=False))
    assert c.post("/yt/listen", json=CARD).json()["status"] == "loading"
    assert c.post("/yt/listen", json=CARD).json()["status"] == "loading"  # asked again: not a second download
    with app.db.session() as s:
        its = s.query(IngestItem).all()
        assert len(its) == 1 and its[0].origin == "listen" and its[0].canon_json["extra"]["yt_id"] == CARD["id"]
        its[0].status, its[0].reasons_json = "not_found", ["не скачалось: not a bot"]
        s.commit()
    r = c.post("/yt/listen", json=CARD).json()
    assert r["status"] == "failed" and "not a bot" in r["reason"]
    assert c.post("/yt/listen", json={**CARD, "again": True}).json()["status"] == "loading"


def test_a_channel_link_lists_its_songs_and_a_youtube_author_gets_a_section(app, monkeypatch):
    calls = []

    def channel(self, ref, limit=80):
        calls.append(ref)
        return {"id": "UCKiGTNCGYfh_md5SxhM9g8w", "name": "cherilady", "handle": "@honeymoon_sakura", "followers": None,
                "items": [dict(CARD, artists=["cherilady"], uploader="cherilady", channel_id="UCKiGTNCGYfh_md5SxhM9g8w")]}

    monkeypatch.setattr(youtube.YouTubeMusic, "channel", channel)
    listen._YT_CHANNELS.clear()
    c = TestClient(create_app(app, start_workers=False))
    r = c.get("/yt/tracks", params={"q": "@honeymoon_sakura"}).json()
    assert r["channel"]["name"] == "cherilady" and len(r["items"]) == 1
    # an ordinary artist: no YouTube section, YouTube not even asked
    assert c.get("/artists/GONE.Fludd/youtube").json()["channel"] is None
    c.post("/yt/listen", json={**CARD, "artists": ["cherilady"], "channel_id": "UCKiGTNCGYfh_md5SxhM9g8w"})
    r = c.get("/artists/cherilady/youtube").json()
    assert r["channel"]["id"] == "UCKiGTNCGYfh_md5SxhM9g8w" and r["items"][0]["id"] == CARD["id"]
    assert len(calls) == 1  # kept for an hour


def test_songs_among_a_channels_videos():
    assert youtube.is_song("Полматери - ничего личного (cover)", 160_000)
    assert youtube.is_song("Звонки-3G кавер", 147_000)
    assert youtube.is_song("мечта", 150_000)
    assert not youtube.is_song("Это видео должен посмотреть каждый. Все, чего ты хочешь, уже есть в твоей жизни.", 295_000)
    assert not youtube.is_song("Как почувствовать себя счастливее?", 200_000)
    assert not youtube.is_song("Подружиться с самим собой", 582_000)


def test_a_synced_track_tells_its_youtube_author_without_ingest_items(app):
    # owner 2026-12-18: cherilady came to the laptop by sync — no ingest item there, only the track
    import json

    from hearth.db.ids import uuid7
    from hearth.db.models import Track
    from hearth.db.ops import now_ms

    with app.db.session() as s:
        w = app.writer(s)
        w.create(Track, id=uuid7(), user_id=app.user_id, file_hash="x" * 64, title="Рядом С Тобой - Gone.Fludd (cover)",
                 artists_json=["cherilady🪷🦢"], duration_ms=108000, match_status="auto", match_confidence=1.0,
                 match_note=json.dumps({"source": "youtube", "yt_id": "lUD2l3nErU0", "yt_channel": "UCKiGTNCGYfh_md5SxhM9g8w"}),
                 added_at=now_ms(), preview=False)
    with app.db.session() as s:
        assert listen.yt_author_channel(app, s, "cherilady🪷🦢") == "UCKiGTNCGYfh_md5SxhM9g8w"
        assert listen.yt_author_channel(app, s, "GONE.Fludd") is None


def test_album_cover_is_set_and_removed(app, tmp_path):
    import io

    from PIL import Image

    from hearth.db.models import Album, Track
    from hearth.library.scanner import scan

    from .conftest import make_mp3

    make_mp3(tmp_path / "m/a.mp3", "сбежим", "drowsyy", "сбежим", 300, secs=1)
    scan(app, tmp_path / "m")
    with app.db.session() as s:
        album_id = s.query(Track).one().album_id
    buf = io.BytesIO()
    Image.new("RGB", (1600, 900), (200, 40, 120)).save(buf, "PNG")
    c = TestClient(create_app(app, start_workers=False))
    r = c.put(f"/albums/{album_id}/cover", content=buf.getvalue())
    assert r.status_code == 200
    with app.db.session() as s:
        a = s.get(Album, album_id)
        assert a.cover_file_hash == r.json()["cover"]
        img = Image.open(app.cfg.covers_dir / s.get(__import__("hearth.db.models", fromlist=["Cover"]).Cover, a.cover_file_hash).path_rel)
        assert img.size == (900, 900)  # cropped to a square
        assert s.query(Track).one().palette_json
    assert c.put(f"/albums/{album_id}/cover", content=b"not an image").status_code == 400
    assert c.delete(f"/albums/{album_id}/cover").status_code == 200
    with app.db.session() as s:
        assert s.get(Album, album_id).cover_file_hash is None and s.query(Track).one().palette_json is None


class _Ydl:
    """yt-dlp that answers with these entries and keeps the addresses it was asked for"""

    def __init__(self, entries, asked):
        self.entries, self.asked = entries, asked

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def extract_info(self, url, download=False):
        self.asked.append(url)
        return {"channel": "Eclypse_me", "channel_id": "UCpx9ARPRS4fNFlou4lV_Qrg", "entries": self.entries}


SNIPPET = {"id": "4-UxskKhNJI", "title": "funeral — $250 open (Snippet 06.09.2026)", "channel": "Eclypse_me",
           "channel_id": "UCpx9ARPRS4fNFlou4lV_Qrg", "duration": 25}


def test_a_snippet_is_found_and_its_uploader_by_the_exact_nick(app, monkeypatch):
    # owner 2026-12-20: the 25 s video came from YouTube and was dropped (nothing under 30 s was shown)
    asked: list = []
    monkeypatch.setattr(youtube.YouTubeMusic, "_ydl", lambda self, **o: _Ydl([SNIPPET], asked))
    c = TestClient(create_app(app, start_workers=False))
    r = c.get("/yt/tracks", params={"q": SNIPPET["title"]}).json()
    assert [t["id"] for t in r["items"]] == [SNIPPET["id"]] and r["author"] is None
    r = c.get("/yt/tracks", params={"q": "eclypse_me"}).json()
    assert r["author"]["id"] == SNIPPET["channel_id"]


def test_a_channel_shows_snippets_apart_and_can_be_searched(app, monkeypatch):
    asked: list = []
    talk = {"id": "aaaaaaaaaaa", "title": "мадкид ходит по столу пока их снимает", "duration": 18}
    song = {"id": "zwc_5jrzKdw", "title": "funeral — involved", "duration": 101}
    monkeypatch.setattr(youtube.YouTubeMusic, "_ydl", lambda self, **o: _Ydl([SNIPPET, talk, song], asked))
    listen._YT_CHANNELS.clear()
    c = TestClient(create_app(app, start_workers=False))
    items = c.get("/yt/channel/UCpx9ARPRS4fNFlou4lV_Qrg").json()["items"]
    assert [(t["id"], t["short"]) for t in items] == [(SNIPPET["id"], True), (song["id"], False)]
    c.get("/yt/channel/UCpx9ARPRS4fNFlou4lV_Qrg", params={"q": "funeral open"})
    assert asked[0].endswith("/videos") and asked[1].endswith("/search?query=funeral+open")


def test_one_track_of_an_ep_is_not_a_single():
    from hearth.library.dedup import release_kind

    assert release_kind("00 Pools - EP", 1, 4) == "ep"
    assert release_kind("Maersk - Single", 1, 1) == "single"
    assert release_kind("melancholia", 1, 7) == "album"
    assert release_kind("бесишь", 1, 1) == release_kind("бесишь", 1, None) == "single"
    assert release_kind("27mix", 12, 12) == release_kind("27mix (Deluxe)", 12, 12) == "album"


def test_a_soundcloud_track_from_search_can_be_heard_without_adding(app, monkeypatch):
    """owner 2026-12-22: «Треки с SoundCloud» in «Поиск» had no ▶."""
    from hearth.ingest.sources import scsets

    up = {"kind": "track", "id": 42, "title": "drowsyy - Люби меня, Алина", "duration": 150000,
          "permalink_url": "https://soundcloud.com/x/y", "user": {"username": "someone"}}
    asked = []
    monkeypatch.setattr(scsets, "api", lambda path, *a, **k: asked.append(path) or dict(up))
    c = TestClient(create_app(app, start_workers=False))
    assert c.post("/sc/track/listen", json={"id": 42}).json()["status"] == "loading"
    assert c.post("/sc/track/listen", json={"id": 42}).json()["status"] == "loading"  # not a second download
    assert asked == ["tracks/42"]
    with app.db.session() as s:
        its = s.query(IngestItem).all()
        assert len(its) == 1 and its[0].origin == "listen" and its[0].canon_json["extra"]["sc_id"] == 42
        assert its[0].canon_json["artists"] == ["drowsyy"]
        its[0].status, its[0].reasons_json = "not_found", ["обрезан"]
        s.commit()
    r = c.post("/sc/track/listen", json={"id": 42}).json()
    assert r["status"] == "failed" and r["reason"] == "обрезан"
    assert c.post("/sc/track/listen", json={"id": 42, "again": True}).json()["status"] == "loading"


def test_a_reupload_becomes_the_original_or_lets_go_of_the_channel(app, tmp_path, monkeypatch):
    """owner 2026-12-22: «Спать с тобой» from jost's channel, renamed to Пошлая Молли — the single kept jost's name,
    title and picture, and her page showed jost's videos."""
    import json

    from hearth.db.models import Album, Track
    from hearth.library import original
    from hearth.library.scanner import scan
    from hearth.metadata.matcher import Matcher

    from .conftest import make_mp3

    monkeypatch.setattr(Matcher, "enrich", lambda self, tid, **k: None)
    yt = json.dumps({"source": "youtube", "yt_id": "abcdefgh123", "yt_channel": "UCjost"})
    for i, name in enumerate(("a", "b")):
        make_mp3(tmp_path / f"m{i}/{name}.mp3", f"ПОШЛАЯ МОЛЛИ - СПАТЬ С ТОБОЙ {name}", "jost", f"video {name}", 300 + i, secs=1)
    scan(app, tmp_path / "m0")
    scan(app, tmp_path / "m1")
    with app.db.session() as s:
        ts = s.query(Track).order_by(Track.title).all()
        for t, title in zip(ts, ("Спать с тобой", "Другая"), strict=True):
            app.writer(s).update(t, match_note=yt, title=title, artists_json=["Пошлая Молли"])
        s.commit()
        a0, a1 = ts[0].album_id, ts[1].album_id
        tid0 = ts[0].id
    c = TestClient(create_app(app, start_workers=False))
    assert next(t for t in c.get("/library/tracks").json() if t["id"] == tid0)["yt"] is True

    pick = {"track_id": tid0, "source": "itunes", "id": "1", "title": "Спать с тобой", "artists": ["Пошлая Молли"],
            "album": "Paska", "year": 2017, "cover_url": None}
    to = c.post(f"/albums/{a0}/original", json={"picks": [pick]}).json()["album_id"]
    with app.db.session() as s:
        t = s.get(Track, tid0)
        al = s.get(Album, to)
        assert al.title == "Paska" and al.artists_json == ["Пошлая Молли"] and to != a0
        assert t.match_status == "manual" and not original.anchored(t) and json.loads(t.match_note)["yt_id"] == "abcdefgh123"
        assert s.get(Album, a0).deleted  # the video's «album» is gone

    c.post(f"/albums/{a1}/original", json={"plain": True})
    with app.db.session() as s:
        al = s.get(Album, a1)
        assert al.title == "Другая" and al.artists_json == ["Пошлая Молли"]
        assert not any(original.anchored(t) for t in s.query(Track).all())


def test_the_release_is_set_by_hand(app, tmp_path):
    """owner 2026-12-22: a way to set the album, its artist and year when no catalog knows the song."""
    from hearth.db.models import Album, Track
    from hearth.library.scanner import scan

    from .conftest import make_mp3

    make_mp3(tmp_path / "m/a.mp3", "Спать с тобой", "jost", "video", 300, secs=1)
    make_mp3(tmp_path / "n/b.mp3", "Другая", "Пошлая Молли", "Paska", 320, secs=1)
    make_mp3(tmp_path / "n/c.mp3", "Третья", "Пошлая Молли", "Paska", 340, secs=1)
    scan(app, tmp_path / "m")
    scan(app, tmp_path / "n")
    with app.db.session() as s:
        a = s.query(Track).filter_by(title="Спать с тобой").one()
        tid, own = a.id, a.album_id
        paska = s.query(Track).filter_by(title="Другая").one().album_id
        other = s.query(Track).filter_by(title="Третья").one().id
    c = TestClient(create_app(app, start_workers=False))
    # alone on its album: renamed in place
    r = c.patch(f"/tracks/{tid}/release", json={"album": "Спать с тобой", "album_artists": ["Пошлая Молли"], "year": 2018}).json()
    assert r["album_id"] == own
    with app.db.session() as s:
        al = s.get(Album, own)
        assert (al.title, al.artists_json, al.year) == ("Спать с тобой", ["Пошлая Молли"], 2018)
    # onto an album the library has: moved, its own one gone
    assert c.patch(f"/tracks/{tid}/release", json={"album": "paska", "album_artists": ["Пошлая Молли"]}).json()["album_id"] == paska
    with app.db.session() as s:
        assert s.get(Track, tid).album_id == paska and s.get(Album, own).deleted
    # out of an album with others: a new one, the old one stays
    new = c.patch(f"/tracks/{other}/release", json={"album": "Сингл", "album_artists": ["Пошлая Молли"], "year": 2020}).json()["album_id"]
    with app.db.session() as s:
        assert new != paska and not s.get(Album, paska).deleted and s.get(Album, new).year == 2020
    assert c.patch(f"/tracks/{tid}/release", json={"album": " ", "album_artists": []}).status_code == 400
