"""Releases hidden as «не этого исполнителя» (owner 2026-12-06: Deezer glued a namesake's five sleep albums onto
drowsyy — same artist id). Hidden ones leave the discography (behind «Скрытые»), new releases and the «Волна по
новинкам», and their tracks never come in «Поток» (recs/engine.Graph drops them from every Deezer answer; the
cached ones go at once)."""

from __future__ import annotations

import logging

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import HiddenRelease, Track
from ..db.ops import now_ms

log = logging.getLogger(__name__)


def hidden_keys(s: Session, user_id: str) -> set[str]:
    return set(s.scalars(select(HiddenRelease.key).where(HiddenRelease.user_id == user_id, HiddenRelease.value == 1)))


def hidden_dz(app: App) -> set[int]:
    """Deezer album ids hidden by this user."""
    with app.db.session() as s:
        keys = hidden_keys(s, app.user_id)
    return {int(k[3:]) for k in keys if k.startswith("dz:") and k[3:].isdigit()}


def confirmed_dz(app: App) -> set[int]:
    """Deezer album ids the user said are the artist's own («Это его», or shown again after a hide)."""
    with app.db.session() as s:
        keys = set(s.scalars(select(HiddenRelease.key).where(HiddenRelease.user_id == app.user_id, HiddenRelease.value == 0)))
    return {int(k[3:]) for k in keys if k.startswith("dz:") and k[3:].isdigit()}


def listed(s: Session, user_id: str) -> list[dict]:
    rows = s.scalars(select(HiddenRelease).where(HiddenRelease.user_id == user_id, HiddenRelease.value == 1)
                     .order_by(HiddenRelease.added_at.desc()))
    return [{"key": r.key, "title": r.title, "artist": r.artist, "added_at": r.added_at} for r in rows]


def set_hidden(app: App, key: str, title: str, artist: str, hidden: bool) -> None:
    with app.db.session() as s:
        w = app.writer(s)
        w.upsert(HiddenRelease, {"user_id": app.user_id, "key": key}, title=title, artist=artist,
                 value=1 if hidden else 0, added_at=now_ms())
        s.commit()
    if hidden and key.startswith("dz:"):
        _drop_cached(app, int(key[3:]))
    _forget_candidates(app)


def _drop_cached(app: App, album_id: int) -> None:
    """«Поток» cache tracks from that release go now (the Deezer track answer is cached: no extra requests)."""
    from ..api.listen import DZ, _api
    from ..recs import cache

    with app.db.session() as s:
        rows = s.execute(select(Track.id, Track.deezer_id).where(
            Track.user_id == app.user_id, Track.preview.is_(True), Track.deleted.is_(False),
            Track.deezer_id.is_not(None))).all()
    api = _api(app)
    for tid, did in rows:
        try:
            alb = ((api.get_json(f"{DZ}/track/{did}") or {}).get("album")) or {}
        except Exception as e:
            log.warning("hidden release: track %s: %s", did, e)
            continue
        if alb.get("id") == album_id:
            cache.evict(app, tid)


def _forget_candidates(app: App) -> None:
    """«Новые находки» / «Поток» candidates were ranked with the release in: rebuild them."""
    (app.cfg.data_dir / "reports" / "recs_candidates.json").unlink(missing_ok=True)
