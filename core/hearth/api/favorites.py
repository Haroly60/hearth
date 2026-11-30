from __future__ import annotations

from collections import Counter
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import Album, Favorite, Track
from ..db.ops import now_ms
from .deps import get_app, get_session

router = APIRouter()


def artist_key(name: str) -> str:
    return name.strip().lower()


@router.get("/favorites")
def list_favorites(app: App = Depends(get_app), s: Session = Depends(get_session)):
    favs = list(s.scalars(select(Favorite).where(Favorite.user_id == app.user_id, Favorite.value == 1)
                          .order_by(Favorite.added_at.desc())))
    out = []
    artist_keys = {f.key for f in favs if f.kind == "artist"}
    covers: dict[str, Counter] = {k: Counter() for k in artist_keys}
    if artist_keys:
        for t, cover in s.execute(select(Track, Album.cover_file_hash).outerjoin(Album, Album.id == Track.album_id)
                                  .where(Track.user_id == app.user_id, Track.deleted.is_(False))):
            for a in t.artists_json or []:
                k = artist_key(a)
                if k in covers and cover:
                    covers[k][cover] += 1
    for f in favs:
        if f.kind == "album":
            a = s.get(Album, f.key)
            if a is None or a.deleted:
                continue
            out.append({"kind": "album", "key": f.key, "name": a.title, "sub": ", ".join(a.artists_json or []),
                        "cover": a.cover_file_hash})
        else:
            c = covers.get(f.key)
            out.append({"kind": "artist", "key": f.key, "name": f.name, "sub": "Исполнитель",
                        "cover": c.most_common(1)[0][0] if c else None})
    return out


class FavBody(BaseModel):
    key: str
    name: str
    value: int


@router.put("/favorites/{kind}")
def set_favorite(kind: Literal["artist", "album"], body: FavBody, app: App = Depends(get_app),
                 s: Session = Depends(get_session)):
    key = artist_key(body.key) if kind == "artist" else body.key
    if kind == "album":
        a = s.get(Album, key)
        if a is None or a.user_id != app.user_id:
            raise HTTPException(404, "album not found")
    w = app.writer(s)
    w.upsert(Favorite, {"user_id": app.user_id, "kind": kind, "key": key}, name=body.name,
             value=1 if body.value else 0, added_at=now_ms())
    return {"ok": True}
