from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..context import App
from ..db.ids import uuid7
from ..db.models import PlayEvent
from .deps import get_app, get_session

router = APIRouter()


class PlayEventBody(BaseModel):
    track_id: str
    started_at: int
    listened_ms: int
    duration_ms: int
    end_reason: Literal["finished", "skipped", "stopped", "next_auto"]
    source: str = "library"
    context_id: str | None = None


@router.post("/play_events")
def play_event(body: PlayEventBody, app: App = Depends(get_app), s: Session = Depends(get_session)):
    app.writer(s).create(PlayEvent, id=uuid7(), user_id=app.user_id, device_id=app.identity.device_id,
                         **body.model_dump())
    return {"ok": True}


@router.get("/stats/home")
def home(days: int = 30, app: App = Depends(get_app), s: Session = Depends(get_session)):
    """Recently played contexts (album/playlist/track) and top artists by listening time."""
    from collections import defaultdict

    from sqlalchemy import select

    from ..db.models import Album, Playlist, Track
    from ..db.ops import now_ms

    events = s.execute(
        select(PlayEvent, Track, Album)
        .join(Track, Track.id == PlayEvent.track_id)
        .outerjoin(Album, Album.id == Track.album_id)
        .where(PlayEvent.user_id == app.user_id, Track.deleted.is_(False))
        .order_by(PlayEvent.started_at.desc())
    ).all()

    recent: list[dict] = []
    seen: set[str] = set()
    for ev, t, alb in events:
        if len(recent) >= 12:
            break
        if ev.source == "album" and alb is not None:
            key = f"album:{alb.id}"
            item = {"kind": "album", "id": alb.id, "title": alb.title, "subtitle": ", ".join(alb.artists_json or []),
                    "cover": alb.cover_file_hash}
        elif ev.source == "playlist" and ev.context_id:
            pl = s.get(Playlist, ev.context_id)
            if pl is None or pl.deleted:
                continue
            key = f"playlist:{pl.id}"
            item = {"kind": "playlist", "id": pl.id, "title": pl.name, "subtitle": "Плейлист",
                    "cover": pl.cover_hash or (alb.cover_file_hash if alb else None)}
        else:
            key = f"track:{t.id}"
            item = {"kind": "track", "id": t.id, "title": t.title, "subtitle": ", ".join(t.artists_json or []),
                    "cover": alb.cover_file_hash if alb else None}
        if key in seen:
            continue
        seen.add(key)
        item["played_at"] = ev.started_at
        recent.append(item)

    def top(since: int | None) -> list[dict]:
        ms: dict[str, int] = defaultdict(int)
        plays: dict[str, int] = defaultdict(int)
        covers: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
        names: dict[str, str] = {}
        for ev, t, alb in events:
            if since and ev.started_at < since:
                continue
            for a in (t.artists_json or [])[:1]:  # credit the primary artist
                k = a.lower()
                names.setdefault(k, a)
                ms[k] += ev.listened_ms
                plays[k] += 1
                if alb and alb.cover_file_hash:
                    covers[k][alb.cover_file_hash] += ev.listened_ms
        ranked = sorted(ms, key=lambda k: ms[k], reverse=True)[:3]
        return [{"name": names[k], "listened_ms": ms[k], "plays": plays[k],
                 "cover": max(covers[k], key=covers[k].get) if covers[k] else None} for k in ranked]

    since = now_ms() - days * 86_400_000
    artists = top(since)
    period = f"{days} дней"
    if len(artists) < 3:
        artists, period = top(None), "всё время"
    return {"recent": recent, "top_artists": artists, "top_period": period}
