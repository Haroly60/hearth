"""Listening metrics (SPEC §8). Pure functions over play events so they are unit-testable and can run
on any device (the hub recomputes the same numbers after sync)."""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

EARLY_SKIP_MS = 30_000
HALF_LIFE_DAYS = 60
DAY_MS = 86_400_000


@dataclass(frozen=True)
class Play:
    track_id: str
    started_at: int  # unix ms
    listened_ms: int
    duration_ms: int
    end_reason: str  # finished | skipped | stopped | next_auto
    artists: tuple[str, ...] = ()
    genre: str | None = None


def fraction(p: Play) -> float:
    if p.end_reason in ("finished", "next_auto"):
        return 1.0
    return max(0.0, min(1.0, p.listened_ms / p.duration_ms)) if p.duration_ms > 0 else 0.0


def is_skip(p: Play) -> bool:
    return p.end_reason == "skipped"


def is_early_skip(p: Play) -> bool:
    return p.end_reason == "skipped" and p.listened_ms < EARLY_SKIP_MS


def judged(plays: Iterable[Play]) -> list[Play]:
    """"Stopped" (closed the app, paused forever) says nothing about the track: excluded from rates."""
    return [p for p in plays if p.end_reason != "stopped"]


def retention(plays: Iterable[Play]) -> float | None:
    """Average share of a track that really sounded. Not the median (until 2026-12-08): with more than half of the tracks
    played to the end it is always 100 %. And not fraction(): a track scrubbed to its end was not heard whole."""
    fr = [max(0.0, min(1.0, p.listened_ms / p.duration_ms)) for p in judged(plays) if p.duration_ms > 0]
    return sum(fr) / len(fr) if fr else None


def skip_rate(plays: Iterable[Play]) -> float | None:
    j = judged(plays)
    return sum(map(is_skip, j)) / len(j) if j else None


def early_skip_rate(plays: Iterable[Play]) -> float | None:
    j = judged(plays)
    return sum(map(is_early_skip, j)) / len(j) if j else None


def decay(age_ms: float, half_life_days: float = HALF_LIFE_DAYS) -> float:
    return 0.5 ** (max(0.0, age_ms) / (half_life_days * DAY_MS))


def play_signal(p: Play) -> float:
    """+1 for a full listen, proportional for partial, -0.5 for skipping in the first 30 s, 0 for "stopped"."""
    if p.end_reason == "stopped":
        return 0.0
    if is_early_skip(p):
        return -0.5
    return fraction(p)


LIKE_WEIGHT = 3.0


def affinity(plays: Iterable[Play], now: int, likes: dict[str, int] | None = None,
             half_life_days: float = HALF_LIFE_DAYS) -> dict[str, dict[str, float]]:
    """Time-decayed affinity to tracks, artists (primary 1.0, featured 0.5) and genres.
    Likes are a standing signal (no decay): +3 / -3 for the track, spread to its artists and genre."""
    out: dict[str, dict[str, float]] = {"track": defaultdict(float), "artist": defaultdict(float),
                                        "genre": defaultdict(float)}
    meta: dict[str, Play] = {}
    for p in plays:
        meta[p.track_id] = p
        v = play_signal(p) * decay(now - p.started_at, half_life_days)
        _spread(out, p, v)
    for tid, val in (likes or {}).items():
        if val and tid in meta:
            _spread(out, meta[tid], LIKE_WEIGHT * (1 if val > 0 else -1))
        elif val:
            out["track"][tid] += LIKE_WEIGHT * (1 if val > 0 else -1)
    return {k: dict(v) for k, v in out.items()}


def _spread(out, p: Play, v: float) -> None:
    out["track"][p.track_id] += v
    for i, a in enumerate(p.artists):
        out["artist"][a] += v if i == 0 else v * 0.5
    if p.genre:
        out["genre"][p.genre.lower()] += v


def hours(plays: Iterable[Play], tz_offset_min: int = 0) -> list[int]:
    """Listening ms per local hour of day. tz_offset_min = minutes to ADD to UTC (Moscow: +180)."""
    h = [0] * 24
    for p in plays:
        local = p.started_at + tz_offset_min * 60_000
        h[(local // 3_600_000) % 24] += p.listened_ms
    return h


def daily(plays: Iterable[Play], start: int, end: int, tz_offset_min: int = 0) -> list[dict]:
    """Listening ms per local day in [start, end)."""
    off = tz_offset_min * 60_000
    first = (start + off) // DAY_MS
    last = (end - 1 + off) // DAY_MS
    days = {d: 0 for d in range(first, last + 1)}
    for p in plays:
        d = (p.started_at + off) // DAY_MS
        if d in days:
            days[d] += p.listened_ms
    return [{"day": d * DAY_MS, "ms": ms} for d, ms in days.items()]


def top(plays: Iterable[Play], key, n: int = 10) -> list[tuple[str, int, int]]:
    """[(key, listened_ms, plays)] by listening time; key(p) returns an iterable of keys."""
    ms: dict[str, int] = defaultdict(int)
    cnt: dict[str, int] = defaultdict(int)
    for p in plays:
        for k in key(p):
            if k:
                ms[k] += p.listened_ms
                cnt[k] += 1
    return sorted(((k, ms[k], cnt[k]) for k in ms), key=lambda r: (-r[1], -r[2], r[0]))[:n]


def counts_as_listen(p: Play) -> bool:
    """A «прослушивание» for per-track counters: played to the end or for at least 30 s."""
    return p.end_reason in ("finished", "next_auto") or p.listened_ms >= EARLY_SKIP_MS


def track_counts(plays: Iterable[Play]) -> dict[str, tuple[int, int]]:
    """track_id -> (listens, last started_at of any event). Short skips/stops do not count as listens
    but still mark the track as recently played."""
    out: dict[str, tuple[int, int]] = {}
    for p in plays:
        n, last = out.get(p.track_id, (0, 0))
        out[p.track_id] = (n + counts_as_listen(p), max(last, p.started_at))
    return out


def streak(plays: Iterable[Play], now: int, tz_offset_min: int = 0) -> int:
    """Consecutive local days with listening, ending today (or yesterday if nothing yet today)."""
    off = tz_offset_min * 60_000
    days = {(p.started_at + off) // DAY_MS for p in plays if p.listened_ms > 0}
    d = (now + off) // DAY_MS
    if d not in days:
        d -= 1
    n = 0
    while d in days:
        n += 1
        d -= 1
    return n


def safe(x: float | None) -> float | None:
    return None if x is None or math.isnan(x) else round(x, 4)
