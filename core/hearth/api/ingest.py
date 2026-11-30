from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import IngestItem, Track
from ..ingest.canon import read_exportify
from ..ingest.pipeline import canon_from_track, new_item
from ..ingest.worker import item_dict
from .deps import get_app, get_session

router = APIRouter()


def _worker(request: Request):
    return request.app.state.ingest


class IngestBody(BaseModel):
    query: str


@router.post("/ingest")
def ingest(body: IngestBody, request: Request, app: App = Depends(get_app)):
    if not body.query.strip():
        raise HTTPException(400, "empty query")
    iid = new_item(app, body.query, origin="spotify" if "open.spotify.com" in body.query else "search")
    _worker(request).kick()
    return {"id": iid}


@router.post("/ingest/csv")
def ingest_csv(request: Request, text: str = Body(..., media_type="text/plain"), app: App = Depends(get_app)):
    """Exportify CSV: one queued item per row, with Spotify's own canon (ISRC, explicit, credits)."""
    canons = read_exportify(text)
    for c in canons:
        new_item(app, c.query_text, origin="csv", canon=c)
    _worker(request).kick()
    return {"queued": len(canons)}


@router.get("/ingest")
def list_ingest(limit: int = 200, app: App = Depends(get_app), s: Session = Depends(get_session)):
    q = (select(IngestItem).where(IngestItem.user_id == app.user_id).order_by(IngestItem.created_at.desc()).limit(limit))
    return [item_dict(it) for it in s.scalars(q)]


def _own(s: Session, app: App, iid: str) -> IngestItem:
    it = s.get(IngestItem, iid)
    if it is None or it.user_id != app.user_id:
        raise HTTPException(404)
    return it


@router.post("/ingest/{iid}/accept")
def accept(iid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    it = _own(s, app, iid)
    if it.status == "proposed":  # audit suggestion: now go and search
        it.status = "queued"
        s.commit()
        _worker(request).kick()
        return item_dict(it)
    if it.status != "review":
        raise HTTPException(409, f"item is {it.status}")
    s.commit()
    return item_dict(_worker(request).ingest.accept(iid))


@router.post("/ingest/{iid}/reject")
def reject(iid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    _own(s, app, iid)
    s.commit()
    return item_dict(_worker(request).ingest.reject(iid))


@router.post("/ingest/{iid}/retry")
def retry(iid: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    it = _own(s, app, iid)
    it.status, it.error = "queued", None
    s.commit()
    _worker(request).kick()
    return item_dict(it)


@router.get("/ingest/{iid}/audio")
def staged_audio(iid: str, app: App = Depends(get_app), s: Session = Depends(get_session)):
    """Listen to a staged candidate before accepting it."""
    it = _own(s, app, iid)
    if not it.staged_path or not Path(it.staged_path).exists():
        raise HTTPException(404)
    return FileResponse(it.staged_path)


@router.post("/tracks/{track_id}/replace")
def replace_version(track_id: str, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    """«Заменить версию»: search the original (explicit) again; on success only the file changes."""
    t = s.get(Track, track_id)
    if t is None or t.user_id != app.user_id:
        raise HTTPException(404)
    canon = canon_from_track(app, track_id)
    iid = new_item(app, canon.query_text, origin="replace", canon=None, replace_track_id=track_id)
    _worker(request).kick()
    return {"id": iid}
