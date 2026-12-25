from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.fracindex import keys_after, safe_between
from ..db.models import Album, Favorite, TrackOrder
from ..db.ops import now_ms
from ..library.dedup import artist_covers, name_key
from .deps import get_app, get_session

router = APIRouter()


def artist_key(name: str) -> str:
    return name.strip().lower()


@router.get("/favorites")
def list_favorites(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    favs = list(s.scalars(select(Favorite).where(Favorite.user_id == app.user_id, Favorite.value == 1)
                          .order_by(Favorite.added_at.desc())))
    out = []
    covers = artist_covers(s, app.user_id) if any(f.kind == "artist" for f in favs) else {}
    for f in favs:
        if f.kind == "album":
            a = s.get(Album, f.key)
            if a is None or a.deleted:
                continue
            out.append({"kind": "album", "key": f.key, "name": a.title, "sub": ", ".join(a.artists_json or []),
                        "cover": a.cover_file_hash})
        else:
            out.append({"kind": "artist", "key": f.key, "name": f.name, "sub": "Исполнитель",
                        "cover": covers.get(name_key(f.name))})
    return out


SCOPE = "favorites"  # in track_order, `track_id` is «artist:<key>» | «album:<id>» | «playlist:<id>»


def _order(s: Session, user_id: str) -> dict[str, str]:
    return dict(s.execute(select(TrackOrder.track_id, TrackOrder.position_key)
                          .where(TrackOrder.user_id == user_id, TrackOrder.scope == SCOPE, TrackOrder.position_key != "")).all())


@router.get("/favorites/order")
def favorites_order(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")) -> list[str]:
    """«Любимое» as the user has dragged it: artists, albums and playlists in one list; [] = never dragged."""
    return [i for _, i in sorted((k, i) for i, k in _order(s, app.user_id).items())]


class OrderBody(BaseModel):
    items: list[str]  # all of it as it is to stand
    moved: str | None = None  # the one that was dragged; None: the whole order is new


@router.put("/favorites/order")
def set_favorites_order(body: OrderBody, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    items = list(dict.fromkeys(body.items))
    if any(i.split(":", 1)[0] not in ("artist", "album", "playlist") or ":" not in i for i in items):
        raise HTTPException(400, "items: artist:<key> | album:<id> | playlist:<id>")
    w, own = app.writer(s), _order(s, app.user_id)
    rest = [i for i in items if i != body.moved]
    keys = [own.get(i) for i in rest]
    if body.moved in items and all(keys) and keys == sorted(set(keys)):  # one row changes: moves on two devices merge
        at = items.index(body.moved)
        new = {body.moved: safe_between(keys[at - 1] if at else None, keys[at] if at < len(keys) else None)}
    else:
        new = dict(zip(items, keys_after(None, len(items)), strict=True))
    for i, k in new.items():
        if own.get(i) != k:
            w.upsert(TrackOrder, {"user_id": app.user_id, "scope": SCOPE, "track_id": i}, position_key=k)
    return {"ok": True}


class FavBody(BaseModel):
    key: str
    name: str
    value: int


@router.put("/favorites/{kind}")
def set_favorite(kind: Literal["artist", "album"], body: FavBody, app: App = Depends(get_app),
                 s: Session = Depends(get_session, scope="function")):
    key = artist_key(body.key) if kind == "artist" else body.key
    if kind == "album":
        a = s.get(Album, key)
        if a is None or a.user_id != app.user_id:
            raise HTTPException(404, "album not found")
    w = app.writer(s)
    w.upsert(Favorite, {"user_id": app.user_id, "kind": kind, "key": key}, name=body.name,
             value=1 if body.value else 0, added_at=now_ms())
    return {"ok": True}


# ---------------------------------------------------------------- «не этого исполнителя» (library/hidden.py)

class HideBody(BaseModel):
    key: str  # "dz:<album id>" | "sc:<set id>"
    title: str = ""
    artist: str = ""
    hidden: bool = True


@router.get("/releases/hidden")
def hidden_releases(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from ..library.hidden import listed

    return listed(s, app.user_id)


@router.put("/releases/hidden")
def hide_release(body: HideBody, app: App = Depends(get_app)):
    from ..library.hidden import set_hidden

    if not (body.key.startswith(("dz:", "sc:")) and body.key[3:].isdigit()):
        raise HTTPException(400, "key: dz:<id> | sc:<id>")
    set_hidden(app, body.key, body.title, body.artist, body.hidden)
    return {"ok": True}
