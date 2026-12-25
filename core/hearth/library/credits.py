"""Everybody who is on the song (owner 2026-12-25: MERTCAET «LuvDemon» — Deezer names only MERTCAET, Genius also suziksss).
The store often leaves a guest out; Genius has them. Only added, never taken away or renamed, and only when it is surely this
song: the same title, not another version, the same main artist, and everybody we have is there too. Artists changed since the
track came (by hand, by «Проверить») are the user's: left alone. Each track is looked up once."""

from __future__ import annotations

import json
import logging
import queue
import threading
import time
from collections import Counter
from collections.abc import Callable
from difflib import SequenceMatcher
from pathlib import Path

from sqlalchemy import select

from ..context import App
from ..db.models import OpLog, Track
from ..textio import read_json, write_json
from .dedup import canon_artists, name_key

log = logging.getLogger("hearth.credits")
A_DAY = 150  # of the older tracks: Genius cuts off who asks a lot
PAUSE_S = 1.5
_lock = threading.Lock()


def everybody(song: dict) -> list[str]:
    """The names on a Genius song, main ones first."""
    from ..metadata.genius import clean_name

    main = song.get("primary_artists") or ([song["primary_artist"]] if song.get("primary_artist") else [])
    out: list[str] = []
    for a in [*main, *(song.get("featured_artists") or [])]:
        n = clean_name(a.get("name") or "")
        if n and name_key(n) not in {name_key(x) for x in out}:
            out.append(n)
    return out


def missing(g, title: str, artists: list[str]) -> list[str]:
    """Names to add; empty: nothing, or not sure. Raises GeniusDown."""
    from ..metadata.genius import _OTHER_VERSION, _keys

    if not artists or not title.strip() or _OTHER_VERSION.search(title):
        return []
    song = g.song(title, artists[:1])
    if not song or _OTHER_VERSION.search(song.get("title") or ""):
        return []
    names = everybody(song)
    known = {k for n in names for k in _keys(n)}
    if len(names) > 8 or not names or name_key(artists[0]) not in {k for a in song.get("primary_artists") or [song.get("primary_artist") or {}] for k in _keys(a.get("name") or "")}:
        return []
    ours = {name_key(a) for a in artists}
    in_title = name_key(title)
    if not ours <= known:
        return []
    return [n for n in names if not _keys(n) & ours and name_key(n) not in in_title]


def _near(a: str, names: list[str]) -> bool:
    """The same person, maybe spelt another way or glued to a neighbour («lazzy» / «Lazyy», «Rolso & Jefe»)."""
    k = name_key(a)
    return any(k in o or o in k or SequenceMatcher(None, k, o).ratio() >= 0.7 for o in map(name_key, names) if k and o)


def left_out(tags: list[str], store: list[str]) -> list[str]:
    """Who the file names and the store does not, when the store names nobody else: it has them all but forgot the guests. (Until
    2026-12-25 a match with Deezer wiped them.)"""
    if not store or not all(_near(a, tags) for a in store):
        return []
    return [a for a in tags if not _near(a, store)]


def bring_back(app: App) -> int:
    """Tracks whose artists a match cut within a day of their coming: back from the op-log. Changed later or more than once: the user's."""
    n = 0
    with app.db.session() as s:
        rows = s.execute(select(OpLog.entity_id, OpLog.value_json, OpLog.hlc).join(Track, Track.id == OpLog.entity_id).where(
            OpLog.entity == "tracks", OpLog.field == "artists_json", Track.user_id == app.user_id, Track.deleted.is_(False),
            Track.match_status == "auto").order_by(OpLog.hlc)).all()
        ops: dict[str, list] = {}
        for tid, value, hlc in rows:
            ops.setdefault(tid, []).append((json.loads(value) or [], int(hlc.split(".")[0])))
        for tid, h in ops.items():
            if len(h) != 2 or h[1][1] - h[0][1] > 86_400_000:
                continue
            t = s.get(Track, tid)
            now = list(t.artists_json or [])
            if now == h[1][0] and (back := left_out(h[0][0], now)):
                app.writer_for(s, t).update(t, artists_json=canon_artists(s, app.user_id, [*now, *back]))
                n += 1
    return n


def _path(app: App) -> Path:
    return app.cfg.data_dir / "reports" / "credits.json"


def _seen(app: App) -> dict:
    try:
        d = read_json(_path(app))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _spelling(s, user_id: str) -> dict[str, str]:
    """key -> how the library writes the name most often."""
    seen: dict[str, Counter] = {}
    for arts in s.scalars(select(Track.artists_json).where(Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False))):
        for a in arts or []:
            seen.setdefault(name_key(a), Counter())[a] += 1
    return {k: c.most_common(1)[0][0] for k, c in seen.items()}


def complete(app: App, ids: list[str], pause: float = PAUSE_S) -> int:
    """Looks the tracks up and adds who is missing. → how many tracks changed."""
    from ..metadata.genius import GeniusDown, for_app
    from ..metadata.http import ApiClient

    g = for_app(app, ApiClient(app.db, app.cfg.user_agent))
    changed = 0
    with _lock:
        seen = _seen(app)
        try:
            for n, tid in enumerate(i for i in ids if i not in seen):
                with app.db.session() as s:
                    t = s.get(Track, tid)
                    if t is None or t.deleted:
                        continue
                    title, artists = t.title, list(t.artists_json or [])
                    at = [int(x.split(".")[0]) for x in s.scalars(select(OpLog.hlc).where(
                        OpLog.entity == "tracks", OpLog.entity_id == tid, OpLog.field == "artists_json").order_by(OpLog.hlc))]
                    ours = len(at) <= 1 or t.match_status == "auto" and len(at) <= 3 and at[1] - at[0] <= 86_400_000
                more: list[str] = []
                if ours:  # as it came and as it was matched, not by hand
                    if n:
                        time.sleep(pause)
                    try:
                        more = missing(g, title, artists)
                    except GeniusDown:
                        break  # the rest another time
                seen[tid] = int(time.time())
                if not more:
                    continue
                with app.db.session() as s:
                    t = s.get(Track, tid)
                    if t is None or t.deleted or list(t.artists_json or []) != artists:
                        continue
                    spelt = _spelling(s, app.user_id)
                    app.writer_for(s, t).update(t, artists_json=canon_artists(s, app.user_id, [*artists, *(spelt.get(name_key(a), a) for a in more)]))
                changed += 1
        finally:
            write_json(_path(app), seen)
    return changed


def older(app: App, limit: int = A_DAY) -> int:
    """The daily portion of the library, the newest first."""
    seen = _seen(app)
    with app.db.session() as s:
        ids = [i for i in s.scalars(select(Track.id).where(Track.user_id == app.user_id, Track.deleted.is_(False),
                                                           Track.preview.is_(False)).order_by(Track.added_at.desc())) if i not in seen]
    return complete(app, ids[:limit])


_soon: queue.Queue = queue.Queue()
_thread: threading.Thread | None = None


def soon(app: App, track_id: str, done: Callable[[], None]) -> None:
    """A track has just come: in the background, the search and the player do not wait for it."""
    global _thread
    _soon.put((app, track_id, done))
    if _thread is None or not _thread.is_alive():
        _thread = threading.Thread(target=_run, name="credits", daemon=True)
        _thread.start()


def _run() -> None:
    while True:
        try:
            app, tid, done = _soon.get(timeout=30)
        except queue.Empty:
            return
        try:
            if complete(app, [tid]):
                done()
        except Exception as e:
            log.warning("credits %s: %r", tid, e)
