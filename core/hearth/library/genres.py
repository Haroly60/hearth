"""Track genres (2026-12-05). Files tagged by the user keep their own genre; tracks without one (Deezer-matched
imports, «Поток» finds, search) get the Deezer album genre once, written through the op-log like any edit, so
stats and «Поток» need no network for it later. SoundCloud-only tracks (no Deezer id) stay empty: «Поток» takes
their artist's family from the artist's other tracks (recs/graph.py), a guess is not written into the data."""

from __future__ import annotations

import logging

from sqlalchemy import select

from ..context import App
from ..db.models import Track
from ..metadata.http import ApiClient
from ..metadata.sources import Deezer

log = logging.getLogger("hearth.genres")


def deezer_genre(api: ApiClient, deezer_track_id: int | str) -> str | None:
    """The first genre of the track's album on Deezer (two cached requests); None if unknown."""
    t = api.get_json(f"{Deezer.BASE}/track/{deezer_track_id}") or {}
    alb = (t.get("album") or {}).get("id")
    if not alb:
        return None
    # not from the cache: answers cached before 2026-12-05 carry genre names in the IP's language
    a = api.get_json(f"{Deezer.BASE}/album/{alb}", cache=False) or {}
    gs = (a.get("genres") or {}).get("data") or []
    return (gs[0].get("name") or None) if gs else None


def backfill(app: App, limit: int = 200) -> int:
    """Genre for library tracks that have a Deezer id but no genre. Returns how many were filled."""
    api = ApiClient(app.db, app.cfg.user_agent)
    with app.db.session() as s:
        todo = list(s.execute(select(Track.id, Track.deezer_id).where(
            Track.user_id == app.user_id, Track.deleted.is_(False), Track.deezer_id.is_not(None),
            (Track.genre.is_(None)) | (Track.genre == "")).limit(limit)))
    found: dict[str, str] = {}
    for tid, dz in todo:
        try:
            g = deezer_genre(api, dz)
        except Exception as e:  # network: next time
            log.warning("genre %s: %s", dz, e)
            break
        if g:
            found[tid] = g
    if found:
        with app.db.session() as s:
            for tid, g in found.items():
                t = s.get(Track, tid)
                if t is not None and not t.genre:
                    app.writer_for(s, t).update(t, genre=g)
    return len(found)


def backfill_covers(app: App, limit: int = 50) -> int:
    """Albums without a cover that have a track with a Deezer id: the Deezer album cover (2026-12-05: «Поток»
    finds were imported without one). Cache rows stay local (writer_for)."""
    from ..db.models import Album
    from .covers import store_cover

    api = ApiClient(app.db, app.cfg.user_agent)
    dz = Deezer(api)
    done = 0
    with app.db.session() as s:
        rows = s.execute(select(Album, Track.deezer_id).join(Track, Track.album_id == Album.id).where(
            Album.user_id == app.user_id, Album.deleted.is_(False), Album.cover_file_hash.is_(None),
            Track.deleted.is_(False), Track.deezer_id.is_not(None))).all()
        seen: set[str] = set()
        for alb, did in rows:
            if alb.id in seen or done >= limit:
                continue
            seen.add(alb.id)
            try:
                c = dz.track(str(did))
                data = api.get_bytes(c.cover_url) if c and c.cover_url else None
            except Exception as e:
                log.warning("cover %s: %s", alb.title, e)
                continue
            if not data:
                continue
            w = app.writer_for(s, alb)
            cover = store_cover(s, w, app.cfg.covers_dir, data, "deezer")
            if cover is None:
                continue
            w.update(alb, cover_file_hash=cover.hash)
            for t in s.scalars(select(Track).where(Track.album_id == alb.id, Track.palette_json.is_(None))):
                app.writer_for(s, t).update(t, palette_json=cover.palette_json)
            done += 1
    return done
