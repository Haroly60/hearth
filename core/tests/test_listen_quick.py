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
