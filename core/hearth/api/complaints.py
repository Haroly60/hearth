"""«Не та версия»: complaints about a track's file (complaints.py)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import complaints as C
from ..context import App
from ..db.models import Complaint, Track
from .deps import get_app, get_session

router = APIRouter()


class Body(BaseModel):
    kind: str
    detail: str | None = None
    note: str | None = None
    at_ms: int | None = None


class Answer(BaseModel):
    ok: bool


class Pick(BaseModel):
    key: str


def _own(app: App, s: Session, cid: str) -> None:
    c = s.get(Complaint, cid)
    if c is None or c.user_id != app.user_id:
        raise HTTPException(404)
    s.rollback()  # the calls below write in sessions of their own


def _do(request: Request, fn) -> dict:
    try:
        r = fn()
    except ValueError as e:
        raise HTTPException(409, str(e)) from None
    request.app.state.ingest.kick()
    return {"ok": True, "result": r}


@router.post("/tracks/{track_id}/complaint")
def complain(track_id: str, body: Body, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    t = s.get(Track, track_id)
    if t is None or t.user_id != app.user_id or t.deleted:
        raise HTTPException(404)
    s.rollback()
    return _do(request, lambda: C.create(app, track_id, body.kind, body.detail, body.note, body.at_ms))


@router.get("/complaints")
def complaints(app: App = Depends(get_app)):
    return C.listing(app)


@router.get("/complaints/report")
def report(app: App = Depends(get_app)):
    return C.report(app)


class Saved(BaseModel):
    made_at: int


@router.post("/complaints/report/saved")
def report_saved(body: Saved, app: App = Depends(get_app)):
    """The report file was saved: the next one starts after it."""
    app.cfg.report_saved_at = max(app.cfg.report_saved_at, body.made_at)
    app.cfg.save()
    return {"ok": True}


@router.post("/complaints/{cid}/answer")
def answer(cid: str, body: Answer, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    _own(app, s, cid)
    return _do(request, lambda: C.answer(app, request.app.state.ingest.ingest, cid, body.ok))


@router.post("/complaints/{cid}/retry")
def retry(cid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    if (c := s.get(Complaint, cid)) is not None and c.status == "searching":
        raise HTTPException(409, "поиск ещё идёт")
    _own(app, s, cid)
    return _do(request, lambda: C.search(app, cid))


@router.post("/complaints/{cid}/pick")
def pick(cid: str, body: Pick, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    _own(app, s, cid)
    return _do(request, lambda: C.pick(app, cid, body.key))


@router.post("/complaints/{cid}/close")
def close(cid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    _own(app, s, cid)
    return _do(request, lambda: C.close(app, cid))
