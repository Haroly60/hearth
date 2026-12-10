"""«Проверить» → дубли: artist spellings and duplicate tracks, merged only on user confirmation."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import ArtistAlias
from ..library import dedup
from .deps import get_app, get_session

router = APIRouter()


@router.get("/dedup")
def overview(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    return {"artists": dedup.artist_groups(s, app.user_id), "tracks": dedup.track_groups(s, app.user_id),
            "albums": dedup.album_groups(s, app.user_id),
            "aliases": dedup.list_aliases(s, app.user_id)}


class ArtistMerge(BaseModel):
    key: str
    name: str


@router.post("/dedup/artists/merge")
def merge_artists(body: list[ArtistMerge], app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    w = app.writer(s)
    changed = 0
    for m in body:
        try:
            changed += dedup.merge_artists(s, w, app.user_id, m.key, m.name)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
    s.commit()
    return {"changed": changed}


class TrackMerge(BaseModel):
    keep: str
    drop: list[str]


@router.post("/dedup/tracks/merge")
def merge_tracks(body: list[TrackMerge], app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    w = app.writer(s)
    for m in body:
        try:
            dedup.merge_tracks(s, w, app.user_id, m.keep, m.drop)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
    s.commit()
    return {"ok": True}


class AlbumMerge(BaseModel):
    target: str
    others: list[str]


@router.post("/dedup/albums/merge")
def merge_albums(body: list[AlbumMerge], app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    w = app.writer(s)
    moved = 0
    for m in body:
        try:
            moved += dedup.merge_albums(s, w, app.user_id, m.target, m.others)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
    return {"moved": moved}


class Ignore(BaseModel):
    kind: str  # artist | track
    key: str


@router.post("/dedup/ignore")
def ignore(body: Ignore, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    if body.kind not in ("artist", "track", "album", "album_name"):
        raise HTTPException(400, "kind")
    dedup.ignore(s, app.writer(s), app.user_id, body.kind, body.key)
    return {"ok": True}


@router.delete("/dedup/aliases/{key}")
def drop_alias(key: str, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Forget the note: future imports keep their own spelling (already merged names stay as they are)."""
    a = s.get(ArtistAlias, (app.user_id, key))
    if a is None:
        raise HTTPException(404)
    app.writer(s).update(a, value=0)
    return {"ok": True}


# ---------------------------------------------------------------- albums split into singles

@router.get("/albums/regroup")
def regroup_list(app: App = Depends(get_app)):
    from ..library import regroup

    p = regroup._report_path(app)
    return {"checked_at": int(p.stat().st_mtime * 1000) if p.exists() else None, "albums": regroup.proposals(app)}


@router.post("/albums/regroup/scan")
def regroup_scan(request: Request, app: App = Depends(get_app)):
    from ..library import regroup

    job = request.app.state.jobs.submit("albums", lambda progress: {"albums": len(regroup.scan(app, progress))})
    return {"job_id": job.id}


class RegroupApply(BaseModel):
    deezer_ids: list[int]


@router.post("/albums/regroup/apply")
def regroup_apply(body: RegroupApply, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from ..library import regroup

    moved = 0
    for d in body.deezer_ids:
        moved += regroup.apply(app, s, d)
        s.flush()
    return {"moved": moved}
