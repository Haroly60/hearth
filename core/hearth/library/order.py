"""The user's own order of «Треки» and «Любимые» (a friend's wish, 2026-12-06).

Without any move the order is «newest first»: every track has an implied key made of its time of adding. Moving a
track stores one key for it, between its new neighbours' — nothing else is renumbered, and moves made on two devices
merge like any other change (fractional index, as in playlists). A new download always comes in on top, above what was
dragged there too (owner 2026-12-12: «поменял местами, скачались новые — они выше»): the top of the list is the
implied key of «now», so later tracks, whose keys are smaller, go above it. Playlists keep their order instead."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.fracindex import DIGITS, safe_between
from ..db.models import Track, TrackOrder
from ..db.ops import now_ms

SCOPES = ("library", "liked")
_MAX = 62**8 - 1  # ms since 1970 fit into 8 digits until the year 8888


def implied_key(added_at: int, track_id: str) -> str:
    n, out = max(0, _MAX - int(added_at or 0)), ""
    for _ in range(8):
        n, r = divmod(n, 62)
        out = DIGITS[r] + out
    # tracks added in the same moment need different keys (something must fit between them); never ends with «0»
    return out + "".join(c for c in track_id if c in DIGITS)[-12:] + "V"


def keys(s: Session, user_id: str, scope: str) -> list[tuple[str, str]]:
    """[(key, track id)] in order."""
    own = dict(s.execute(select(TrackOrder.track_id, TrackOrder.position_key)
                         .where(TrackOrder.user_id == user_id, TrackOrder.scope == scope)).all())
    return sorted((own.get(tid) or implied_key(at, tid), tid) for tid, at in s.execute(
        select(Track.id, Track.added_at).where(Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False))))


def move(app: App, s: Session, scope: str, ids: list[str], after: str | None) -> None:
    """Put `ids` (in this order) right after the track `after`; None = on top."""
    cur = keys(s, app.user_id, scope)
    have, moving = {t for _, t in cur}, set(ids)
    rest = [(k, t) for k, t in cur if t not in moving]
    i = 0 if after is None else next((n + 1 for n, (_, t) in enumerate(rest) if t == after), None)
    if i is None:
        raise LookupError(after)
    lo = rest[i - 1][0] if i else None
    hi = rest[i][0] if i < len(rest) else None
    if lo is None and (hi is None or (now := implied_key(now_ms(), "")) < hi):
        lo = now  # «on top» = as new as now: what is added later comes above
    w = app.writer(s)
    for tid in dict.fromkeys(ids):
        if tid not in have:
            continue
        lo = safe_between(lo, hi)
        w.upsert(TrackOrder, {"user_id": app.user_id, "scope": scope, "track_id": tid}, position_key=lo)


def lift_new(app: App) -> int:
    """Tracks dragged to the top before 2026-12-12 sat above every later download for good: they move to «now»
    (their order kept), so the next downloads come in above them. Nothing to do once done."""
    n = 0
    with app.db.session() as s:
        for scope in SCOPES:
            now = implied_key(now_ms(), "")
            top = [t for k, t in keys(s, app.user_id, scope) if k < now]
            if top:
                move(app, s, scope, top, None)
                n += len(top)
    return n
