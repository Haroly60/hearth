from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import Album, Favorite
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
