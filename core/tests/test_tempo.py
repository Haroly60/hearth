"""Sped-up SoundCloud sets and YouTube's refusal (a friend's list, 2026-12-06)."""
import pytest

from hearth.api.listen import tempo
from hearth.ingest.sources import youtube

STORE = [("DB Intro", 65_000), ("Dragonborn", 189_000), ("ACAB", 131_000), ("Wasabi", 175_000), ("Hokage", 150_000)]


def test_tempo():
    fast = [(t, round(d * k)) for (t, d), k in zip(STORE, (0.935, 0.946, 0.935, 0.953, 0.927), strict=True)]
    assert 1.05 < tempo(fast, STORE) < 1.08
    assert tempo(STORE, STORE) is None
    assert tempo([(t, d + 1500) for t, d in STORE], STORE) is None  # longer tails: not a tempo
    one = [STORE[0], STORE[1], (STORE[2][0], 100_000), *STORE[3:]]
    assert tempo(one, STORE) is None  # a single other cut
    assert tempo([("Other", 100_000)] * 5, STORE) is None
    slow = [(t, round(d * 1.15)) for t, d in STORE]
    assert tempo(slow, STORE) == pytest.approx(0.87, abs=0.01)


def test_youtube_refusal_pauses_it(monkeypatch):
    monkeypatch.setattr(youtube, "_blocked_until", 0.0)
    with pytest.raises(ValueError), youtube._watch():
        raise ValueError("Video unavailable")
    assert not youtube.blocked()
    with pytest.raises(youtube.YouTubeBlocked), youtube._watch():
        raise ValueError("ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies")
    assert youtube.blocked() and not youtube.YouTubeMusic().available()
    with pytest.raises(youtube.YouTubeBlocked), youtube._watch():
        raise AssertionError("not asked again")
    asked = []
    with youtube.anyway(), youtube._watch():  # a version picked by hand is still tried
        asked.append(1)
    assert asked and youtube.blocked()
