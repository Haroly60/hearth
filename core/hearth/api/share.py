"""«Поделиться»: a link or a file for a messenger (hearth/share.py), and what friends shared (hearth/shared.py)."""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import share, shared
from ..context import App
from .deps import get_app, get_session

router = APIRouter()


def _tell(fn, *a):
    try:
        return fn(*a)
    except share.ShareError as e:
        raise HTTPException(400, str(e)) from e


class What(BaseModel):
    track_ids: list[str]
    name: str = ""
    kind: share.Kind = ""
    path: str = ""


@router.post("/share/link")
def link(body: What, app: App = Depends(get_app)):
    return {"parts": _tell(share.make_link, app, body.track_ids, body.name, body.kind)}


@router.post("/share/file")
def file(body: What, app: App = Depends(get_app)):
    return _tell(share.make_file, app, body.track_ids, body.name, Path(body.path), body.kind)


class Got(BaseModel):
    text: str | None = None
    path: str | None = None


@router.post("/shared")
def open_(body: Got, app: App = Depends(get_app)):
    return {"id": _tell(shared.open_file, app, Path(body.path)) if body.path else _tell(shared.open_link, app, body.text or "")}


@router.get("/shared")
def lists(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    return [shared.card(app, s, r) for r in shared.all_lists(app)]


def _one(app: App, lid: int) -> shared.Received:
    if (r := shared.load(app, lid)) is None:
        raise HTTPException(404, "Этого списка уже нет")
    return r


@router.get("/shared/{lid}")
def page(lid: int, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    r = _one(app, lid)
    shared.fill(app, r)
    return shared.view(app, s, r)


@router.get("/shared/{lid}/cover/{n}")
def cover(lid: int, n: int, app: App = Depends(get_app)):
    p = app.cfg.data_dir / "shared" / f"{lid}-{n}.jpg"
    if not p.exists():
        raise HTTPException(404)
    return FileResponse(p, media_type="image/jpeg")


@router.delete("/shared/{lid}")
def remove(lid: int, app: App = Depends(get_app)):
    shared.remove(app, lid)
    return {"ok": True}


class Add(BaseModel):
    keys: list[int] | None = None  # None = everything


@router.post("/shared/{lid}/add")
def add(lid: int, body: Add, request: Request, app: App = Depends(get_app)):
    worker = request.app.state.ingest

    def done() -> None:
        worker.kick()
        worker.publish({"type": "library_changed"})
    return {"playlist_id": _tell(shared.add, app, lid, body.keys, done)}
