from __future__ import annotations

import threading

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..context import App
from ..db.fracindex import safe_between
from ..db.ids import uuid7
from ..db.models import Playlist, PlaylistItem, Track
from ..db.ops import now_ms
from .deps import get_app, get_session
from .library import query_tracks

router = APIRouter()


def _items(s: Session, pid: str) -> list[PlaylistItem]:
    q = (select(PlaylistItem).where(PlaylistItem.playlist_id == pid, PlaylistItem.deleted.is_(False))
         .order_by(PlaylistItem.position_key, PlaylistItem.id))
    return list(s.scalars(q))


def _own(s: Session, app: App, pid: str) -> Playlist:
    p = s.get(Playlist, pid)
    if p is None or p.user_id != app.user_id or p.deleted:
        raise HTTPException(404, "playlist not found")
    return p


@router.get("/playlists")
def list_playlists(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    counts = dict(s.execute(select(PlaylistItem.playlist_id, func.count()).where(PlaylistItem.deleted.is_(False))
                            .group_by(PlaylistItem.playlist_id)).all())
    out = []
    for p in s.scalars(select(Playlist).where(Playlist.user_id == app.user_id, Playlist.deleted.is_(False))
                       .order_by(Playlist.created_at)):
        out.append({"id": p.id, "name": p.name, "description": p.description, "cover": p.cover_hash,
                    "count": counts.get(p.id, 0)})
    return out


class PlaylistBody(BaseModel):
    name: str | None = None
    description: str | None = None


@router.post("/playlists")
def create_playlist(body: PlaylistBody, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    p = app.writer(s).create(Playlist, id=uuid7(), user_id=app.user_id, name=body.name or "Новый плейлист",
                             description=body.description or "", created_at=now_ms())
    return {"id": p.id}


@router.patch("/playlists/{pid}")
def update_playlist(pid: str, body: PlaylistBody, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    app.writer(s).update(_own(s, app, pid), **body.model_dump(exclude_none=True))
    return {"ok": True}


@router.delete("/playlists/{pid}")
def delete_playlist(pid: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    app.writer(s).delete(_own(s, app, pid))
    return {"ok": True}


@router.get("/playlists/{pid}")
def get_playlist(pid: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    p = _own(s, app, pid)
    items = _items(s, pid)
    tracks = {t["id"]: t for t in query_tracks(s, app.user_id, (Track.id.in_([i.track_id for i in items]),))}
    return {"id": p.id, "name": p.name, "description": p.description, "cover": p.cover_hash,
            "items": [{"item_id": i.id, "added_at": i.added_at, **tracks[i.track_id]}
                      for i in items if i.track_id in tracks]}


class AddItems(BaseModel):
    track_ids: list[str]
    after_item_id: str | None = None  # None = append


_adding = threading.Lock()


@router.post("/playlists/{pid}/items")
def add_items(pid: str, body: AddItems, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """A track is in a playlist once: those already there stay where they are. `added`: how many are new."""
    with _adding:  # two quick clicks: the second one must see what the first one wrote
        _own(s, app, pid)
        items = _items(s, pid)
        have = {i.track_id for i in items}
        new = [t for t in dict.fromkeys(body.track_ids) if t not in have]
        keys = [i.position_key for i in items]
        if body.after_item_id:
            idx = next((n for n, i in enumerate(items) if i.id == body.after_item_id), len(items) - 1)
        else:
            idx = len(items) - 1
        lo = keys[idx] if idx >= 0 else None
        hi = keys[idx + 1] if idx + 1 < len(keys) else None
        w = app.writer(s)
        from ..recs.cache import to_playlist_guard

        new = [t for t in to_playlist_guard(app, s, new) if t not in have]  # a «Поток» find joins the library
        for tid in new:
            k = safe_between(lo, hi)
            w.create(PlaylistItem, id=uuid7(), playlist_id=pid, track_id=tid, position_key=k, added_at=now_ms())
            lo = k
        s.commit()
    return {"added": len(new)}


@router.delete("/playlists/{pid}/items/{item_id}")
def remove_item(pid: str, item_id: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    _own(s, app, pid)
    it = s.get(PlaylistItem, item_id)
    if it is None or it.playlist_id != pid:
        raise HTTPException(404)
    app.writer(s).delete(it)
    return {"ok": True}


class RemoveItems(BaseModel):
    item_ids: list[str]


@router.post("/playlists/{pid}/remove")
def remove_items(pid: str, body: RemoveItems, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    _own(s, app, pid)
    w, ids = app.writer(s), set(body.item_ids)
    for it in _items(s, pid):
        if it.id in ids:
            w.delete(it)
    return {"ok": True}


class Move(BaseModel):
    item_ids: list[str]  # in their new order
    after: str | None = None  # the item they go after; None = on top


@router.post("/playlists/{pid}/move")
def move_items(pid: str, body: Move, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    _own(s, app, pid)
    items = _items(s, pid)
    by_id, moving = {i.id: i for i in items}, set(body.item_ids)
    rest = [i for i in items if i.id not in moving]
    at = 0 if body.after is None else next((n + 1 for n, i in enumerate(rest) if i.id == body.after), None)
    if at is None or not moving <= set(by_id):
        raise HTTPException(404)
    lo = rest[at - 1].position_key if at else None
    hi = rest[at].position_key if at < len(rest) else None
    w = app.writer(s)
    for iid in dict.fromkeys(body.item_ids):
        lo = safe_between(lo, hi)
        w.update(by_id[iid], position_key=lo)
    return {"ok": True}


@router.put("/playlists/{pid}/cover")
async def set_cover(pid: str, request: Request, app: App = Depends(get_app)):
    """Own picture for a playlist: centre-cropped to a square, ≤1200 px, stored like any cover (syncs)."""
    import io

    from PIL import Image, ImageOps

    from ..library.covers import store_cover

    data = await request.body()
    if len(data) > 25 * 1024 * 1024:
        raise HTTPException(413, "картинка больше 25 МБ")
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    except Exception as e:
        raise HTTPException(415, "это не картинка") from e
    side = min(img.size)
    img = ImageOps.fit(img, (min(side, 1200), min(side, 1200)), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=90)
    with app.db.session() as s:
        p = _own(s, app, pid)
        w = app.writer(s)
        cov = store_cover(s, w, app.cfg.covers_dir, buf.getvalue(), "user")
        w.update(p, cover_hash=cov.hash)
        return {"cover": cov.hash}


@router.delete("/playlists/{pid}/cover")
def clear_cover(pid: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    app.writer(s).update(_own(s, app, pid), cover_hash=None)
    return {"ok": True}
