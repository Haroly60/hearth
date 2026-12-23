"""Owner 2026-12-07: «99 Problems» was never found when its album was turned on — a worse version may be agreed to."""
import pytest
from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.db.models import Fingerprint, IngestItem, Track
from hearth.ingest import pipeline as P
from hearth.ingest.canon import Canon
from hearth.ingest.scoring import AudioEvidence, score
from hearth.ingest.sources.base import AudioCandidate, Source

from .conftest import make_mp3


class Src(Source):
    def __init__(self, name, cands, error=None):
        self.name, self.cands, self.error, self.asked = name, cands, error, 0

    def available(self):
        return True

    def search(self, canon, limit=8):
        return self.cands

    def download(self, cand, dest):
        self.asked += 1
        if self.error:
            raise RuntimeError(self.error)
        return make_mp3(dest / f"{cand.id}.mp3", "x", "y", secs=10, freq=400 + len(cand.id) * 50)


def cand(src, cid, title="Song", explicit=None, dur=10_000):
    return AudioCandidate(source=src, id=cid, title=title, artists=["Art"], duration_ms=dur, explicit=explicit)


def run(app, monkeypatch, sources, origin="listen", explicit=True):
    ing = P.Ingest(app, sources=sources)
    monkeypatch.setattr(ing, "complete", lambda c: c)
    canon = Canon(title="Song", artists=["Art"], duration_ms=10_000, explicit=explicit, source="deezer",
                  extra={"listen_dz": 7} if origin == "listen" else {})
    return ing.run_item(P.new_item(app, "Art - Song", origin=origin, canon=canon))


@pytest.mark.parametrize("c", [cand("youtube", "a", explicit=False), cand("youtube", "a", title="Song (Clean)")])
def test_censored_only(app, monkeypatch, c):
    it = run(app, monkeypatch, [Src("youtube", [c])])
    assert it.status == "review" and it.candidate_json["fallback"] == "censored"
    app.cfg.listen_fallback = "play"
    assert run(app, monkeypatch, [Src("youtube", [c])]).status == "done"
    assert run(app, monkeypatch, [Src("youtube", [c])], origin="search").status == "review"  # never into the library by itself
    app.cfg.listen_fallback = "skip"
    assert run(app, monkeypatch, [Src("youtube", [c])]).status == "not_found"


def test_another_song_or_version_is_not_offered(app, monkeypatch):
    for c in (cand("youtube", "a", title="Other thing"), cand("youtube", "a", title="Song (BassBoosted)"),
              cand("youtube", "a", dur=60_000)):
        assert run(app, monkeypatch, [Src("youtube", [c])]).status == "not_found"


def test_dead_source_gives_way_to_the_next(app, monkeypatch):
    dead = Src("youtube", [cand("youtube", c) for c in ("a", "bb", "ccc", "dddd")], "The handshake operation timed out")
    ok = Src("soundcloud", [cand("soundcloud", "sc")])
    it = run(app, monkeypatch, [dead, ok], explicit=None)
    assert it.status == "done" and it.candidate_json["source"] == "soundcloud" and dead.asked == 2
    assert P.NET_DOWN in run(app, monkeypatch, [dead], explicit=None).reasons_json  # not «нет такого трека»


def test_offer_through_the_api(app, monkeypatch):
    it = run(app, monkeypatch, [Src("youtube", [cand("youtube", "a", explicit=False)])])
    with TestClient(create_app(app, start_workers=False)) as c:
        ask = lambda: c.post("/listen/prepare", json={"deezer_ids": [7]}).json()[0]  # noqa: E731
        assert ask()["status"] == "offer" and ask()["offer"]["text"] == "с цензурой"
        assert c.patch("/settings", json={"listen_fallback": "bad"}).json()["listen_fallback"] == "ask"
        assert c.post("/listen/accept", json={"deezer_id": 7}).json() == {"ok": True}
        r = ask()
        assert r["status"] == "ready" and r["note"] == "с цензурой"
        assert c.post("/listen/accept", json={"deezer_id": 7}).status_code == 409
    with app.db.session() as s:
        assert s.get(Track, s.get(IngestItem, it.id).track_id).preview  # the cache, not the library


def test_setting_changed_to_play_takes_the_waiting_offer(app, monkeypatch):
    run(app, monkeypatch, [Src("youtube", [cand("youtube", "a", explicit=False)])])
    with TestClient(create_app(app, start_workers=False)) as c:
        c.patch("/settings", json={"listen_fallback": "play"})
        r = c.post("/listen/prepare", json={"deezer_ids": [7]}).json()[0]
        assert r["status"] == "ready" and r["track"]


def test_loudness_guess_gives_way_to_compared_words():
    canon = Canon(title="Song", artists=["Art"], duration_ms=10_000, explicit=True)
    a = score(canon, cand("hitparad", "a"), AudioEvidence(censor_gaps=3))
    b = score(canon, cand("hitparad", "a"), AudioEvidence(censor_gaps=3, words_ok=True))
    assert a.value < P.AUTO <= b.value


def test_failed_preview_is_not_remembered(app, monkeypatch):
    ing = P.Ingest(app, sources=[])
    if not ing.fps.fp.available:
        pytest.skip("no chromaprint")
    monkeypatch.setattr(ing.fps.api, "get_bytes", lambda url: None)
    assert ing.fps.preview("itunes:1", "http://x") is None
    with app.db.session() as s:
        assert s.get(Fingerprint, "preview:itunes:1") is None


def test_another_release_of_the_song_is_named_and_imported_as_it(app, monkeypatch):
    """Owner 2026-12-10: 17 SEVENTEEN «USB» — the treepside remix single heard in full got the album version
    (fingerprint 0.63 to the single's preview, 0.98 to the album's): offered as the album's, imported with its
    metadata, so it lands in that album with its cover."""
    from hearth.metadata.fingerprint import FP
    from hearth.metadata.sources import Candidate

    label = cand("youtube", "a")
    label.official = True  # the label's upload: the album version, credited to the artist alone
    ing = P.Ingest(app, sources=[Src("youtube", [label])])
    monkeypatch.setattr(ing, "complete", lambda c: c)
    monkeypatch.setattr(type(ing.fps.fp), "available", property(lambda self: True), raising=False)
    monkeypatch.setattr(ing, "evidence", lambda canon, path: AudioEvidence(fingerprint_sim=0.63, duration_ms=10_000))
    monkeypatch.setattr(ing.fps.fp, "compute", lambda path: FP(10.0, [1] * 100))
    album_cut = Candidate(source="deezer", source_id="2", title="Song", artists=["Art"], duration_ms=10_000,
                          album="The Album", year=2021, isrc="ALB1", preview="http://p/2")
    remix = Candidate(source="deezer", source_id="1", title="Song", artists=["Art", "Prod"], duration_ms=10_000,
                      album="Song", preview="http://p/1")
    monkeypatch.setattr(ing.deezer, "search", lambda artist, title, limit=10: [remix])  # the search misses it
    dz = {"/track/1": {"artist": {"id": 5}}, "/artist/5/albums": {"data": [{"id": 9}]},
          "/album/9/tracks": {"data": [{"id": 2, "title": "Song", "artist": {"name": "Art"}, "duration": 10,
                                        "preview": "http://p/2"}]}}
    monkeypatch.setattr(ing.api, "get_json", lambda url, *a, **k: next((v for p, v in dz.items() if url.endswith(p)), {}))
    monkeypatch.setattr(ing.deezer, "track", lambda did, fresh=False: album_cut if str(did) == "2" else remix)
    monkeypatch.setattr(ing.fps, "preview", lambda key, url: FP(10.0, [1] * 100) if key == "deezer:2" else None)
    canon = Canon(title="Song", artists=["Art", "Prod"], duration_ms=10_000, album="Song", deezer_id="1",
                  preview="http://p/1", source="deezer", extra={"listen_dz": 1})
    it = ing.run_item(P.new_item(app, "Art - Song", origin="listen", canon=canon))
    assert it.status == "review" and it.candidate_json["fallback"] == "other"
    assert it.candidate_json["recording"]["deezer_id"] == "2" and "The Album" in it.reasons_json[0]
    app.cfg.listen_fallback = "play"  # a different recording is never taken without asking
    with TestClient(create_app(app, start_workers=False)) as c:
        r = c.post("/listen/prepare", json={"deezer_ids": [1]}).json()[0]
        assert r["status"] == "offer" and r["offer"]["text"] == "из «The Album»"
    done = ing.accept(it.id)
    with app.db.session() as s:
        t = s.get(Track, done.track_id)
        assert (t.deezer_id, t.isrc, t.artists_json) == (2, "ALB1", ["Art"])
        from hearth.db.models import Album
        assert s.get(Album, t.album_id).title == "The Album"


def test_offered_copy_of_a_library_file_gone_from_disk_is_kept(app, monkeypatch, tmp_path):
    """Owner 2026-12-11: «Включить» on an offered version did not start the track. The version was the very file of a
    library track (same audio), whose copy on disk was gone: the new copy was thrown away as «we have it»."""
    from hearth.db.models import File

    lib = make_mp3(tmp_path / "x" / "a.mp3", "Song", "Art", secs=10, freq=400 + 50)  # = what Src downloads for «a»
    ing = P.Ingest(app, sources=[Src("youtube", [cand("youtube", "a", explicit=False)])])
    have = ing.import_file(lib, Canon(title="Song", artists=["Art"], album="The Album", source="deezer"), 1.0)
    with app.db.session() as s:
        f = s.get(File, s.get(Track, have).file_hash)
        (app.cfg.lib_root / f.path_rel).unlink()
    monkeypatch.setattr(ing, "complete", lambda c: c)
    canon = Canon(title="Song", artists=["Art"], duration_ms=10_000, explicit=True, source="deezer", extra={"listen_dz": 7})
    ing.run_item(P.new_item(app, "Art - Song", origin="listen", canon=canon))
    with TestClient(create_app(app, start_workers=False)) as c:
        assert c.post("/listen/accept", json={"deezer_id": 7}).json() == {"ok": True}
        r = c.post("/listen/prepare", json={"deezer_ids": [7]}).json()[0]
        assert r["status"] == "ready" and r["track_id"] == have
        assert c.get(f"/stream/{have}").status_code == 200
    with app.db.session() as s:
        f = s.get(File, s.get(Track, have).file_hash)
        assert not f.path_rel.startswith("/") and (app.cfg.lib_root / f.path_rel).exists()


def test_version_taken_while_youtube_refused_is_searched_again_later(app, monkeypatch):
    """Owner 2026-12-11: the 17 SEVENTEEN «USB» remix is only on YouTube, which answered «not a bot»; only the album
    version was offered. The offer says why, and after YouTube's pause the original is looked for again."""
    from hearth.api import listen as L
    from hearth.ingest.sources.youtube import YouTubeBlocked

    class Refusing(Src):
        def download(self, cand, dest):
            raise YouTubeBlocked("YouTube временно не отдаёт музыку этому адресу")

    sources = [Refusing("youtube", [cand("youtube", "yt")]), Src("soundcloud", [cand("soundcloud", "a", explicit=False)])]
    it = run(app, monkeypatch, sources)
    assert it.status == "review" and it.candidate_json.get("down") == P.YT_BLOCKED
    with TestClient(create_app(app, start_workers=False)) as c:
        o = c.post("/listen/prepare", json={"deezer_ids": [7]}).json()[0]
        assert o["status"] == "offer" and o["offer"]["down"] == P.YT_BLOCKED
        assert c.post("/listen/accept", json={"deezer_id": 7}).json() == {"ok": True}
        assert c.post("/listen/prepare", json={"deezer_ids": [7]}).json()[0]["status"] == "ready"
        later = L.now_ms() + L.RETRY_DOWN_MS + 1000
        monkeypatch.setattr(L, "now_ms", lambda: later)
        from hearth.metadata.sources import Candidate
        monkeypatch.setattr(L.Deezer, "track", lambda self, did, fresh=False: Candidate(
            source="deezer", source_id=str(did), title="Song", artists=["Art"], duration_ms=10_000))
        assert c.post("/listen/prepare", json={"deezer_ids": [7]}).json()[0]["status"] == "queued"


def test_same_title_on_another_release_is_not_the_asked_track(app, tmp_path):
    """Owner 2026-12-11: the «USB» remix single was matched by title to the album's «USB» in the library."""
    from hearth.api.listen import _library_index, _title_match

    lib = make_mp3(tmp_path / "x" / "a.mp3", "Song", "Art", secs=10)
    have = P.Ingest(app, sources=[]).import_file(
        lib, Canon(title="Song", artists=["Art"], album="Album", deezer_id="2", isrc="ALB1", source="deezer"), 1.0)
    with app.db.session() as s:
        _, by_title = _library_index(s, app.user_id)
        assert _title_match(s, by_title, "Song", "Art", 1, "REMIX1") is None  # the remix single
        assert _title_match(s, by_title, "Song", "Art", 3, "alb1") == have  # another edition of the same recording
        assert _title_match(s, by_title, "Song", "Art") == have  # nothing known about the asked one


def test_drm_and_a_silent_source_are_said_apart(app, monkeypatch):
    """Owner 2026-12-23: 0x3 «Khaki» — SoundCloud has it under DRM, YouTube was silent; only YouTube was named."""
    c = cand("soundcloud", "sc")
    c.url = "https://soundcloud.com/a/song"
    it = run(app, monkeypatch, [Src("soundcloud", [c], "ERROR: [soundcloud] 1: This video is DRM protected")], explicit=None)
    assert it.status == "not_found" and P.DRM in it.reasons_json
    with TestClient(create_app(app, start_workers=False)) as api:
        ask = lambda **k: api.post("/listen/prepare", json={"deezer_ids": [7], **k}).json()[0]  # noqa: E731
        monkeypatch.setattr("hearth.metadata.sources.Deezer.track", lambda self, i, **k: None)
        w = ask()["why"]
        assert w["drm_url"] == c.url and w["later_s"] is None and w["silent"] == []
        with app.db.session() as s:
            s.get(IngestItem, it.id).reasons_json = [P.DRM, P.YT_BLOCKED]
        assert 0 < ask()["why"]["later_s"] <= 600
        assert ask(again=True)["reason"] == "нет в Deezer"  # «Искать снова»: asked anew, not the old answer
