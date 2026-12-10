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
    monkeypatch.setattr(ing.deezer, "search", lambda artist, title, limit=10: [remix, album_cut])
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
