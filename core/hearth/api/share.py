"""«Поделиться»: a link or a file for a messenger (hearth/share.py)."""

from __future__ import annotations

import logging
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import BaseModel

from .. import share
from ..context import App
from .deps import get_app

router = APIRouter(prefix="/share")
log = logging.getLogger("hearth.share")


def _tell(fn, *a):
    try:
        return fn(*a)
    except share.ShareError as e:
        raise HTTPException(400, str(e)) from e


class What(BaseModel):
    track_ids: list[str]
    name: str = ""
    path: str = ""


class Got(BaseModel):
    text: str | None = None
    path: str | None = None
    index: int = 0


@router.post("/link")
def link(body: What, app: App = Depends(get_app)):
    return {"parts": _tell(share.make_link, app, body.track_ids, body.name)}


@router.post("/file")
def file(body: What, app: App = Depends(get_app)):
    return _tell(share.make_file, app, body.track_ids, body.name, Path(body.path))


@router.post("/open")
def open_(body: Got, app: App = Depends(get_app)):
    return _tell(share.preview, app, body.text, Path(body.path) if body.path else None)


@router.post("/names")
def names(body: Got, app: App = Depends(get_app)):
    return _tell(share.names, app, body.text or "", body.index)


@router.post("/take")
def take(body: Got, request: Request, app: App = Depends(get_app)):
    n = _tell(share.take_link, app, body.text or "")
    request.app.state.ingest.kick()
    return {"queued": n}


def _enrich(app: App, tid: str) -> None:
    from ..metadata.matcher import Matcher

    try:
        Matcher(app).enrich(tid)
    except Exception as e:
        log.info("share enrich: %r", e)


@router.post("/take-file")
def take_file(body: Got, tasks: BackgroundTasks, app: App = Depends(get_app)):
    """One track at a time: the window shows how far it is."""
    tid = _tell(share.take_from_file, app, Path(body.path or ""), body.index)
    if tid:
        tasks.add_task(_enrich, app, tid)  # lyrics, MBID: after the track is there
    return {"track_id": tid}
