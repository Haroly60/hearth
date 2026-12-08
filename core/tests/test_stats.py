from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.library.scanner import scan
from hearth.stats import metrics as m

from .conftest import make_mp3

DAY = m.DAY_MS
NOW = 1_800_000_000_000


def P(tid="t", at=NOW, listened=100_000, dur=200_000, end="finished", artists=("a",), genre=None):
    return m.Play(tid, at, listened, dur, end, artists, genre)


def test_retention_is_average_of_what_sounded():
    plays = [P(listened=200_000), P(listened=210_000), P(listened=100_000), P(listened=20_000, end="skipped"),
             P(listened=10_000, end="stopped")]  # stopped is ignored
    assert abs(m.retention(plays) - 0.65) < 1e-9  # 1, 1, 0.5 (scrubbed to the end), 0.1
    assert m.retention([]) is None


def test_skip_rates():
    plays = [P(end="finished"), P(end="next_auto"), P(listened=40_000, end="skipped"),
             P(listened=5_000, end="skipped"), P(end="stopped")]
    assert m.skip_rate(plays) == 0.5
    assert m.early_skip_rate(plays) == 0.25


def test_affinity_half_life_and_signals():
    assert abs(m.decay(60 * DAY) - 0.5) < 1e-9 and m.decay(0) == 1
    plays = [P("x", NOW, artists=("main", "feat")), P("x", NOW - 60 * DAY, artists=("main", "feat")),
             P("y", NOW, listened=3_000, end="skipped", artists=("other",), genre="Rap")]
    a = m.affinity(plays, NOW)
    assert abs(a["track"]["x"] - 1.5) < 1e-9
    assert abs(a["artist"]["feat"] - 0.75) < 1e-9
    assert a["track"]["y"] == -0.5 and a["genre"]["rap"] == -0.5
    liked = m.affinity(plays, NOW, likes={"y": 1})
    assert liked["track"]["y"] == 2.5 and liked["artist"]["other"] == 2.5


def test_hours_daily_streak_local_time():
    # 21:30 UTC is 00:30 next day in Moscow (+180)
    at = (NOW // DAY) * DAY + 21 * 3_600_000 + 30 * 60_000
    h = m.hours([P(at=at)], tz_offset_min=180)
    assert h[0] == 100_000 and sum(h) == 100_000
    d = m.daily([P(at=at)], at - 2 * DAY, at + 1, tz_offset_min=180)
    assert len(d) == 3 and d[-1]["ms"] == 100_000
    plays = [P(at=NOW - k * DAY) for k in (0, 1, 2, 4)]
    assert m.streak(plays, NOW) == 3
    assert m.streak([P(at=NOW - DAY)], NOW) == 1  # nothing yet today still keeps yesterday's streak
    assert m.streak([P(at=NOW - 3 * DAY)], NOW) == 0


def test_stats_endpoint(app, tmp_path):
    make_mp3(tmp_path / "s/a.mp3", "A", "Art", "Alb", 300)
    make_mp3(tmp_path / "s/b.mp3", "B", "art", "Alb", 400)
    scan(app, tmp_path / "s")
    c = TestClient(create_app(app))
    ids = {t["title"]: t["id"] for t in c.get("/library/tracks").json()}
    from hearth.db.ops import now_ms

    t0 = now_ms() - 3_600_000
    for tid, ms, end in [(ids["A"], 3000, "finished"), (ids["A"], 3000, "finished"), (ids["B"], 1000, "skipped")]:
        c.post("/play_events", json={"track_id": tid, "started_at": t0, "listened_ms": ms, "duration_ms": 3000,
                                     "end_reason": end, "source": "album"})
    dup = {"id": "fixed-1", "track_id": ids["B"], "started_at": t0, "listened_ms": 0, "duration_ms": 3000,
           "end_reason": "stopped", "source": "album"}
    c.post("/play_events", json=dup)
    c.post("/play_events", json=dup)  # offline buffer re-sent it: stored once
    r = c.get("/stats?days=7&tz=180").json()
    assert r["totals"]["plays"] == 4 and r["totals"]["listened_ms"] == 7000 and r["totals"]["tracks"] == 2
    assert r["totals"]["artists"] == 1  # "Art" and "art" are one artist
    assert r["top_tracks"][0]["title"] == "A" and r["top_artists"][0]["plays"] == 4
    assert abs(r["rates"]["skip"] - 1 / 3) < 1e-3  # "stopped" not judged and r["rates"]["early_skip"] == r["rates"]["skip"]
    assert len(r["daily"]) == 8 and sum(r["hours"]) == 7000 and r["totals"]["streak"] == 1
    assert c.get("/stats?days=0").json()["totals"]["plays"] == 4
    tr = c.get("/stats/tracks").json()
    by = {x["id"]: x for x in tr}
    assert by[ids["A"]]["plays"] == 2  # finished twice
    assert by[ids["B"]]["plays"] == 0 and by[ids["B"]]["last"] == t0  # short skip/stop: no listen, still recent


def test_track_counts():
    plays = [P("x", NOW - 10, end="finished"), P("x", NOW, listened=31_000, end="skipped"),
             P("y", NOW - 5, listened=29_000, end="skipped"), P("y", NOW - 1, listened=0, end="stopped")]
    assert m.track_counts(plays) == {"x": (2, NOW), "y": (0, NOW - 1)}
