"""«Радио по треку», «Поток», «Новые находки» (SPEC §9–10)."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import IngestItem, Track
from ..recs import engine
from .deps import get_app, get_session
from .library import query_tracks

router = APIRouter()


def _ordered(s: Session, user_id: str, ids: list[str]) -> list[dict]:
    rows = {t["id"]: t for t in query_tracks(s, user_id, (Track.id.in_(ids),), include_preview=True)}
    return [rows[i] for i in ids if i in rows]


@router.get("/recs/radio/{track_id}")
def radio(track_id: str, n: int = 25, app: App = Depends(get_app), s: Session = Depends(get_session)):
    ids = engine.radio(app, track_id, n)
    if not ids:
        raise HTTPException(404, "track not found")
    return _ordered(s, app.user_id, ids)


class FlowBody(BaseModel):
    novelty: float = 0.3
    only_liked: bool = False  # ignored (removed from the UI 2026-12-04)
    exclude: list[str] = []
    feedback: list[dict] = []
    seed: dict | None = None
    recent: list[str] = []  # the queue's tail before this portion, in play order (caps, first transition)
    n: int = 5


def _went_well(body: FlowBody) -> list[str]:
    seed = [body.seed.get("id")] if body.seed and body.seed.get("kind") == "track" else []
    good = [f.get("track_id") for f in body.feedback if engine.FLOW_EVENTS.get(f.get("event"), 0) > 0]
    return [t for t in dict.fromkeys([*seed, *good]) if t]


class LastFm(BaseModel):
    key: str


@router.get("/flow/lastfm")
def lastfm_state(app: App = Depends(get_app)):
    return {"on": bool(app.cfg.lastfm_key)}  # the key itself is never shown again


@router.put("/flow/lastfm")
def lastfm_connect(body: LastFm, request: Request, app: App = Depends(get_app)):
    from ..recs import lastfm

    key = body.key.strip().lower()
    if (problem := lastfm.check(app, key)) is not None:
        raise HTTPException(400, problem)
    app.cfg.lastfm_key = key
    app.cfg.save()
    request.app.state.flow.kick()
    return {"on": True}


@router.delete("/flow/lastfm")
def lastfm_disconnect(app: App = Depends(get_app)):
    app.cfg.lastfm_key = ""
    app.cfg.save()
    return {"on": False}


@router.post("/flow/next")
def flow_next(body: FlowBody, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    sess = engine.FlowSession(max(0.0, min(1.0, body.novelty)), False, body.exclude, body.feedback, body.seed,
                              body.recent[-20:])
    ids = engine.flow_batch(app, sess, max(1, min(50, body.n)))
    # keep = the player's queue AND this portion: it goes into the queue now, and the cache limits used to drop
    # its (oldest unheard) tracks before the next request — the player then hit a 404 (playback stopped)
    request.app.state.flow.used([*body.exclude, *ids], sess.centre, only=engine.only_key(body.seed), liked=_went_well(body))
    return _ordered(s, app.user_id, ids)


class React(BaseModel):
    # finish / played: heard (stays in the cache, not in the library); skip / dislike: dropped;
    # like / add: into the library
    action: Literal["like", "add", "finish", "played", "skip", "dislike"]


@router.post("/flow/react/{track_id}")
def flow_react(track_id: str, body: React, request: Request, app: App = Depends(get_app)):
    r = engine.react(app, track_id, body.action)
    if r == "removed":
        request.app.state.flow.kick()  # refill
    return {"result": r}


@router.get("/flow/status")
def flow_status(request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    from ..recs import cache, mood

    loading = s.scalar(select(func.count()).select_from(IngestItem).where(
        IngestItem.user_id == app.user_id, IngestItem.origin == "flow",
        IngestItem.status.in_(("queued", "resolving", "searching", "downloading")))) or 0
    fl = request.app.state.flow
    u = cache.usage(app)
    return {"buffer": u["unplayed"], "target": u["limit_tracks"], "cached": u["tracks"], "bytes": u["bytes"],
            "limit_bytes": u["limit_bytes"], "loading": loading, "filling_here": fl.should_fill(),
            "listening": mood.waiting, **fl.status()}


@router.get("/flow/history")
def flow_history(app: App = Depends(get_app)):
    from ..recs import cache

    return cache.history(app)


@router.post("/flow/history/{hid}/add")
def flow_history_add(hid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    """«Добавить» from the history: promote it if still cached, otherwise search it again by its Deezer id."""
    from ..db.models import FlowHistory
    from ..ingest.canon import Canon
    from ..ingest.pipeline import new_item
    from ..recs import cache

    h = s.get(FlowHistory, hid)
    if h is None or h.user_id != app.user_id:
        raise HTTPException(404)
    t = s.get(Track, h.track_id) if h.track_id else None
    if t is not None and not t.deleted:
        if t.preview:
            s.commit()
            cache.promote(app, t.id)
        return {"result": "added", "track_id": t.id}
    canon = Canon(title=h.title, artists=list(h.artists_json or []), duration_ms=h.duration_ms, album=h.album,
                  deezer_id=str(h.deezer_id) if h.deezer_id else None, source="deezer")
    iid = new_item(app, canon.query_text, origin="search", canon=canon)
    request.app.state.ingest.kick()
    return {"result": "searching", "ingest_id": iid}


@router.post("/flow/fill")
def flow_fill(request: Request):
    request.app.state.flow.retry()  # the user asked: fill now (and while «Поток» is in use)
    return {"ok": True}


@router.get("/recs/discover")
def discover(n: int = 30, app: App = Depends(get_app)):
    """«Новые находки»: top candidates that are not in the library (and not already in the buffer)."""
    return engine.candidates(app)[:n]


class AddBody(BaseModel):
    deezer_id: int


@router.post("/recs/discover/add")
def discover_add(body: AddBody, request: Request, app: App = Depends(get_app)):
    from ..ingest.canon import Canon
    from ..ingest.pipeline import new_item

    c = next((x for x in engine.candidates(app) if x["deezer_id"] == body.deezer_id), None)
    if c is None:
        raise HTTPException(404, "candidate not found")
    canon = Canon(title=c["title"], artists=[c["artist"]], duration_ms=c["duration_ms"], isrc=c.get("isrc"),
                  explicit=c.get("explicit"), album=c.get("album"), deezer_id=str(c["deezer_id"]),
                  preview=c.get("preview"), source="deezer")
    iid = new_item(app, canon.query_text, origin="search", canon=canon)
    request.app.state.ingest.kick()
    return {"id": iid}
