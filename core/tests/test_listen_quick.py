"""«Слушать целиком» quick path (owner 2026-12-06, N95 «LO-FUCKWORK 3» on Windows): a track with no words that get
muted takes the label's YouTube Music upload without waiting for every source; anything unsure → the full search."""
from hearth.ingest import pipeline as P
from hearth.ingest.canon import Canon
from hearth.ingest.sources.base import AudioCandidate
from hearth.ingest.sources.youtube import YouTubeMusic

from .conftest import make_mp3


class FakeYT(YouTubeMusic):
    def __init__(self, tmp, dur_ms=3000, title="sad"):
        self.tmp, self.dur, self.title, self.searched = tmp, dur_ms, title, 0

    def available(self):
        return True

    def search_songs(self, canon, limit=5):
        return [AudioCandidate(source="youtube", id="x1", title=self.title, artists=[], duration_ms=0, official=True)]

    def details(self, cand):
        return AudioCandidate(source="youtube", id=cand.id, title=self.title, artists=["N95"], duration_ms=self.dur,
                              official=True, extra={"topic": True, "store_copy": True})

    def search(self, canon, limit=8):
        self.searched += 1
        return []

    def download(self, cand, dest):
        return make_mp3(dest / "x1.mp3", self.title, "N95", secs=3)


def canon(**extra):
    return Canon(title="sad", artists=["N95"], duration_ms=3000, source="deezer", extra={"listen_dz": 1, **extra})


def test_quick_takes_the_label_upload(app, tmp_path):
    yt = FakeYT(tmp_path)
    ing = P.Ingest(app, sources=[yt])
    out = ing.find(canon(sensitive=False), tmp_path / "w")
    assert out.best is not None and out.best.id == "x1" and out.score.value >= P.AUTO
    assert out.tried[0].get("quick") and yt.searched == 0  # no full search


def test_quick_not_for_songs_with_muted_words_or_other_lengths(app, tmp_path):
    assert not P.Ingest._quick_ok(canon(sensitive=True))
    assert not P.Ingest._quick_ok(Canon(title="sad", artists=["N95"], duration_ms=3000, source="deezer"))  # not a listen
    yt = FakeYT(tmp_path, dur_ms=9000)  # another length: not the same recording → the full search
    P.Ingest(app, sources=[yt]).find(canon(sensitive=False), tmp_path / "w")
    assert yt.searched == 1


def test_rescue_runs_a_waiting_track_when_the_lane_is_busy(app, monkeypatch):
    """Windows 2026-12-06: a listen track stayed «загружается…» behind another task of the listen lane."""
    from hearth.db.models import IngestItem
    from hearth.db.ops import now_ms
    from hearth.ingest.worker import IngestWorker

    w = IngestWorker(app)
    ran = []
    monkeypatch.setattr(P.Ingest, "run_item", lambda self, iid: ran.append(iid) or type("D", (), {"status": "done"})())
    iid = P.new_item(app, "N95 sad", origin="listen", canon=canon())
    w.busy["listen"] = ("other", "verify", "долгая проверка", now_ms() - 10_000)
    w.rescue(iid)
    w._helper.join(5)
    assert ran == [iid]
    with app.db.session() as s:
        assert s.get(IngestItem, iid).status == "resolving"  # claimed: the lane will not run it twice
    assert "проверку цензуры" in (w.waiting_on() or "")


def test_prepare_searches_again_when_the_found_track_is_gone(app, monkeypatch):
    """Windows 2026-12-06: N95 «sad» had been fetched, then evicted from the «Поток» cache — «done» with no track
    was answered forever and the player said «загружается…» without end."""
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app
    from hearth.db.models import IngestItem
    from hearth.metadata.sources import Candidate, Deezer

    monkeypatch.setattr(Deezer, "track", lambda self, tid, fresh=False: Candidate(
        source="deezer", source_id=str(tid), title="sad", artists=["N95"], duration_ms=193_000))
    old = P.new_item(app, "N95 sad", origin="listen", canon=canon(listen_dz=3949282011), status="done")
    with app.db.session() as s:
        s.get(IngestItem, old).track_id = "evicted-track"
    api = create_app(app, start_workers=False)
    with TestClient(api) as c:
        r = c.post("/listen/prepare", json={"deezer_ids": [3949282011]}).json()[0]
    assert r["status"] == "queued"
    with app.db.session() as s:
        assert s.query(IngestItem).filter(IngestItem.origin == "listen").count() == 2  # a new search


def test_log_line_never_raises_on_a_cp1251_stream(monkeypatch):
    """Windows 2026-12-06: «Ö/GOAT SYSTEM» in a log line on a cp1251 pipe killed the listen lane and made
    /listen/prepare answer 500 (rescue prints) — «Маленький ярче — Selected Electronic Works 22-26» never started."""
    import io
    import sys

    from hearth.ingest.worker import log

    buf = io.BytesIO()
    monkeypatch.setattr(sys, "stdout", io.TextIOWrapper(buf, encoding="cp1251", errors="strict"))
    log("ingest[listen] start listen «Маленький ярче - Ö/GOAT SYSTEM»")
    sys.stdout.flush()
    assert b"GOAT SYSTEM" in buf.getvalue()
