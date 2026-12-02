"""Artist photos (task 4.1): served from the disk cache, fetched on demand only when the setting is on."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from ..context import App
from ..library import artist_photos as ap
from .deps import get_app

router = APIRouter()
log = logging.getLogger("hearth.artists")
MAX_UPLOAD = 25 * 1024 * 1024


@router.get("/artists/photos")
def photos(app: App = Depends(get_app)):
    """enabled: may the UI ask for any artist; have: keys with a photo on disk (asked even when off)."""
    return {"enabled": app.cfg.artist_photos, "have": ap.known(app), "user": ap.known(app, user_only=True)}


@router.get("/artists/{name}/photo")
def photo(name: str, app: App = Depends(get_app)):
    try:
        p = ap.get_or_fetch(app, name)
    except Exception as e:  # offline / Deezer down: the UI falls back to the cover
        log.warning("artist photo %s: %s", name, e)
        p = ap.existing(app, name)
    if p is None:
        raise HTTPException(404)
    return FileResponse(p, media_type="image/webp", headers={"Cache-Control": "no-cache"})


@router.put("/artists/{name}/photo")
async def upload(name: str, request: Request, app: App = Depends(get_app)):
    data = await request.body()
    if not data or len(data) > MAX_UPLOAD:
        raise HTTPException(413 if data else 400)
    try:
        ap.save_user(app, name, data)
    except Exception as e:
        raise HTTPException(400, f"not an image: {e}") from e
    return {"ok": True, "user": True}


@router.delete("/artists/{name}/photo")
def reset(name: str, app: App = Depends(get_app)):
    ap.reset_user(app, name)
    return {"ok": True, "user": False}
