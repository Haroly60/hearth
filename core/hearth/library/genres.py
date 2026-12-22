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


def genius_covers(app: App, limit: int = 40) -> int:
    """Albums no store gave a cover: from Genius, once, kept in the cover store and synced like any other (owner
    2026-12-22). «Not found» lives in the HTTP cache for a month, so a daily run asks the network nothing new. A
    Genius cover the user removed does not come back: the op-log remembers it was there."""
    import json

    from ..db.models import Album, Cover, OpLog
    from ..metadata.genius import GeniusDown, for_app
    from .covers import small_jpeg, store_cover

    api = ApiClient(app.db, app.cfg.user_agent)
    g = for_app(app, api)
    with app.db.session() as s:
        todo: dict[str, tuple[str, list]] = {}
        for aid, name, title, artists in s.execute(
                select(Album.id, Album.title, Track.title, Track.artists_json).join(Track, Track.album_id == Album.id).where(
                    Album.user_id == app.user_id, Album.deleted.is_(False), Album.cover_file_hash.is_(None),
                    Track.deleted.is_(False))):
            todo.setdefault(aid, (name, []))[1].append((title, list(artists or [])))
        ops = s.execute(select(OpLog.entity_id, OpLog.value_json).where(
            OpLog.entity == "albums", OpLog.field == "cover_file_hash", OpLog.entity_id.in_(list(todo)))).all()
        ours = set(s.scalars(select(Cover.hash).where(Cover.source == "genius")))
    for aid, value in ops:
        if json.loads(value) in ours:
            todo.pop(aid, None)
    done = 0
    for aid, (name, tracks) in list(todo.items())[:limit]:
        url = None
        try:
            for title, artists in tracks[:4]:
                if (url := g.cover(title, artists, name)):
                    break
            data = api.get_bytes(url, timeout=10) if url else None
        except GeniusDown:  # cut off: tomorrow
            break
        except Exception as e:
            log.warning("genius cover %s: %r", name, e)
            continue
        if not data or not (data := small_jpeg(data)):
            continue
        with app.db.session() as s:
            alb = s.get(Album, aid)
            if alb is None or alb.deleted or alb.cover_file_hash:  # changed meanwhile
                continue
            w = app.writer_for(s, alb)
            cover = store_cover(s, w, app.cfg.covers_dir, data, "genius")
            if cover is None:
                continue
            w.update(alb, cover_file_hash=cover.hash)
            for t in s.scalars(select(Track).where(Track.album_id == aid, Track.deleted.is_(False))):
                if not t.palette_json:
                    app.writer_for(s, t).update(t, palette_json=cover.palette_json)
            done += 1
    return done


def backfill_palettes(app: App) -> int:
    """Tracks without colours whose album has a cover: its colours (until 2026-12-12 only the album's first
    downloaded track got them, the rest played in the system accent). No network."""
    from ..db.models import Album, Cover

    n = 0
    with app.db.session() as s:
        rows = s.execute(select(Track, Cover.palette_json).join(Album, Album.id == Track.album_id)
                         .join(Cover, Cover.hash == Album.cover_file_hash)
                         .where(Track.user_id == app.user_id, Track.deleted.is_(False))).all()
        for t, palette in rows:
            if t.palette_json or not palette:  # an empty JSON column reads as None, SQL NULL or JSON 'null' alike
                continue
            app.writer_for(s, t).update(t, palette_json=palette)
            n += 1
    return n


def recolour_covers(app: App) -> int:
    """Once per change of `extract_palette` (cfg.palettes_v < PALETTES_V): every cover's colours are made again
    (2: the bright spot of a dark cover; 3: a colour spread over shades, drowsyy «nwb+»). Tracks that carried the
    old colours of the cover take the new ones."""
    from ..db.models import Cover
    from ..metadata.palette import PALETTES_V, extract_palette

    if app.cfg.palettes_v >= PALETTES_V:
        return 0
    n = 0
    with app.db.session() as s:
        by_colours: dict[tuple, list[Track]] = {}
        for t in s.scalars(select(Track).where(Track.user_id == app.user_id, Track.deleted.is_(False),
                                               Track.palette_json.is_not(None))):
            if t.palette_json:
                by_colours.setdefault(tuple(t.palette_json), []).append(t)
        for c in list(s.scalars(select(Cover).where(Cover.palette_json.is_not(None)))):
            old = list(c.palette_json or [])
            path = app.cfg.covers_dir / c.path_rel
            if not old or not path.exists():
                continue
            try:
                new = extract_palette(path.read_bytes())
            except Exception:
                continue
            if not new or new == old:
                continue
            app.writer_for(s, c).update(c, palette_json=new)
            for t in by_colours.get(tuple(old), []):
                app.writer_for(s, t).update(t, palette_json=new)
            n += 1
    app.cfg.palettes_v = PALETTES_V
    app.cfg.save()
    return n
