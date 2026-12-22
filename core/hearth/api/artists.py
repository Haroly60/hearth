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
    from ..metadata import genius

    return {"enabled": app.cfg.artist_photos, "have": ap.known(app), "ver": ap.versions(app), "user": ap.known(app, user_only=True),
            "source": app.cfg.artist_photo_source, "pending": ap.pending(), "genius": genius.status(),
            "genius_failed": genius.failed(), "genius_key": bool(app.cfg.genius_token)}


@router.get("/artists/header")
def header(u: str, app: App = Depends(get_app)):
    """Genius's header picture, from the disk after the first time (owner 2026-12-22: it loaded on every visit)."""
    p = ap.header_get(app, u) if ap.header_ok(u) else None
    if p is None:
        raise HTTPException(404)
    return FileResponse(p, media_type="image/webp", headers={"Cache-Control": "max-age=31536000, immutable"})


@router.get("/artists/{name}/photo")
def photo(name: str, v: str | None = None, app: App = Depends(get_app)):
    try:
        p = ap.get_or_fetch(app, name)
    except Exception as e:  # offline / Deezer down: the UI falls back to the cover
        log.warning("artist photo %s: %s", name, e)
        p = ap.existing(app, name)
    if p is None:
        raise HTTPException(404)
    # a versioned address (the photo's own time, /artists/photos ver) is that very picture: kept by the window
    cc = "max-age=31536000, immutable" if v else "no-cache"
    return FileResponse(p, media_type="image/webp", headers={"Cache-Control": cc})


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


def library_titles(app: App, name: str, n: int = 3) -> list[str]:
    """A few of the artist's songs in the library: they tell a namesake on Genius apart."""
    from sqlalchemy import select

    from ..db.models import Track
    from ..library.dedup import name_key

    key = name_key(name)
    out: list[str] = []
    with app.db.session() as s:
        for title, arts in s.execute(select(Track.title, Track.artists_json).where(
                Track.user_id == app.user_id, Track.deleted.is_(False)).order_by(Track.added_at)):
            if arts and name_key(arts[0]) == key:
                out.append(title)
                if len(out) >= n:
                    break
    return out


@router.get("/artists/{name}/about")
def about(name: str, app: App = Depends(get_app)):
    """Genius: description, links, header picture (owner 2026-12-21). null when Genius has no such artist (the page
    then shows nothing about it); {"down": why, "retry_in": s} when Genius does not answer (the page says so)."""
    from ..metadata.genius import GeniusDown, for_app, status
    from ..metadata.http import ApiClient

    try:
        a = for_app(app, ApiClient(app.db, app.cfg.user_agent)).artist(name, library_titles(app, name))
        if a and a.get("header"):
            ap.header_soon(app, a["header"])
        return a
    except GeniusDown:
        return status() or {"down": "не отвечает", "retry_in": 60}
    except Exception as e:
        log.info("genius artist %s: %r", name, e)
        return None


@router.put("/genius/key")
def genius_key(body: dict, app: App = Depends(get_app)):
    """The user's own Genius key (owner 2026-12-21): checked with one live request first — a wrong one is not kept
    (a Client Secret looks like a key and gets 401). Empty: back to the site without a key. Saved only on this device."""
    from ..metadata.genius import Genius, GeniusDown, reset
    from ..metadata.http import ApiClient

    token = str(body.get("token") or "").strip()
    try:
        Genius(ApiClient(app.db, app.cfg.user_agent), token or None).check()
    except GeniusDown as e:
        if token and "401" in str(e):
            raise HTTPException(400, str(e)) from e
        ok, why = False, str(e)
    else:
        ok, why = True, ""
    app.cfg.genius_token = token
    app.cfg.save()
    if ok:
        reset()
        from ..library import artist_photos as ap

        ap.forget_genius_none(app)  # «nothing there» from the time Genius only refused: ask again with the key
    return {"ok": ok, "why": why, "key": bool(token)}


@router.get("/genius/check")
def genius_check(app: App = Depends(get_app)):
    """Ask Genius now (the «Проверить» button): {ok, why, key}."""
    from ..metadata.genius import GeniusDown, for_app
    from ..metadata.http import ApiClient

    try:
        for_app(app, ApiClient(app.db, app.cfg.user_agent)).check()
    except GeniusDown as e:
        return {"ok": False, "why": str(e), "key": bool(app.cfg.genius_token)}
    return {"ok": True, "why": "", "key": bool(app.cfg.genius_token)}
