"""What friends shared (owner 2026-12-08: «приятное пользование чужими плейлистами»): a link or a file of «Поделиться» opens
as a page, like an album. Any track plays at once without joining the library; «Добавить к себе» puts the tracks into the
library and, for a playlist, makes the same playlist, in the same order, as they come in.

Kept as <data>/shared/<id>.json, on this computer only. Songs that came as a Deezer number get their names and covers in
the background (`_fill`), also when the page is closed. A song's key is a negative number: the machinery of «Слушать
целиком» (api/listen.py) goes by Deezer ids, and those are positive."""

from __future__ import annotations

import io
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
from pydantic import BaseModel, Field
from sqlalchemy import select

from . import share
from .context import App
from .db.fracindex import DIGITS
from .db.ids import uuid7
from .db.models import IngestItem, Playlist, PlaylistItem, Track
from .db.ops import now_ms
from .ingest.worker import UNFINISHED
from .library.dedup import song_finder
from .share import Kind, ShareError, Song
from .textio import read_text, write_text

log = logging.getLogger("hearth.shared")
MAX_LISTS = 200  # the oldest go
RETRY_S = 15  # Deezer did not answer: asked again while the page is open
_lock = threading.RLock()  # the files
_filling: set[int] = set()
_adding: set[int] = set()
_failed: dict[int, float] = {}


class Item(Song):
    cover: str | None = None  # an address at Deezer, or /shared/<id>/cover/<n> for a file's own
    asked: bool = False  # Deezer has answered about it
    file: int | None = None  # its number in the .hearth file


class Received(BaseModel):
    id: int
    kind: Kind = ""
    name: str = ""
    created_at: int = 0
    parts: int = 1
    got: dict[int, list[Item]] = Field(default_factory=dict)  # part → its songs
    path: str | None = None  # the .hearth file
    playlist_id: str | None = None  # made by «Добавить к себе»

    def items(self) -> dict[int, Item]:
        return {-(self.id * 1_000_000 + p * 10_000 + i + 1): x for p in sorted(self.got) for i, x in enumerate(self.got[p])}


def _dir(app: App) -> Path:
    return app.cfg.data_dir / "shared"


def load(app: App, lid: int) -> Received | None:
    with _lock:
        try:
            return Received.model_validate_json(read_text(_dir(app) / f"{int(lid)}.json"))
        except (OSError, ValueError):
            return None


def _save(app: App, r: Received) -> None:
    write_text(_dir(app) / f"{r.id}.json", r.model_dump_json(exclude_defaults=True))


def all_lists(app: App) -> list[Received]:
    out = [r for p in _dir(app).glob("*.json") if p.stem.isdigit() and (r := load(app, int(p.stem)))]
    return sorted(out, key=lambda r: -r.created_at)


def remove(app: App, lid: int) -> None:
    with _lock:
        for p in (_dir(app) / f"{int(lid)}.json", *_dir(app).glob(f"{int(lid)}-*.jpg")):
            p.unlink(missing_ok=True)


# ---------------------------------------------------------------- what came

def open_link(app: App, text: str) -> int:
    """The messages of one list meet in one list, pasted together or one by one; pasted again, it is the same list."""
    links = share.read_link(text)
    with _lock:
        for x in links:
            r = load(app, x.id) or Received(id=x.id)
            r.kind, r.name, r.parts, r.created_at = x.kind, x.name, x.parts, now_ms()
            r.got.setdefault(x.part, [Item(**s.model_dump()) for s in x.songs])
            _save(app, r)
    _trim(app)
    return links[0].id


def open_file(app: App, path: Path) -> int:
    a = share.read_file(path)
    pics = {}
    for name in dict.fromkeys(c for c in a.covers if c):
        if (data := share.cover_in(path, name)) and _picture(data, _dir(app) / f"{a.id}-{len(pics)}.jpg"):
            pics[name] = f"/shared/{a.id}/cover/{len(pics)}"
    items = [Item(**t.model_dump(include={"title", "artists", "duration_ms", "isrc", "deezer_id", "explicit", "album", "year"}),
                  cover=pics.get(c or ""), file=i, asked=bool(c)) for i, (t, c) in enumerate(zip(a.tracks, a.covers, strict=True))]
    with _lock:
        old = load(app, a.id)
        _save(app, Received(id=a.id, kind=a.kind, name=a.name, created_at=now_ms(), got={1: items}, path=str(path),
                            playlist_id=old.playlist_id if old else None))
    _trim(app)
    return a.id


def _picture(data: bytes, dst: Path) -> bool:
    """The friend's bytes are not served as they are."""
    from PIL import Image

    try:
        img = Image.open(io.BytesIO(data))
        img.thumbnail((640, 640))
        dst.parent.mkdir(parents=True, exist_ok=True)
        img.convert("RGB").save(dst, "JPEG", quality=88)
        return True
    except Exception:
        return False


def _trim(app: App) -> None:
    for r in all_lists(app)[MAX_LISTS:]:
        remove(app, r.id)


# ---------------------------------------------------------------- names and covers

def fill(app: App, r: Received) -> None:
    """Names and covers from Deezer in the background, when something is missing."""
    with _lock:
        if (r.id in _filling or time.monotonic() - _failed.get(r.id, -RETRY_S) < RETRY_S
                or not any(x.deezer_id and not x.asked for x in r.items().values())):
            return
        _filling.add(r.id)
    threading.Thread(target=_fill, args=(app, r.id), name="shared-names", daemon=True).start()


def _fill(app: App, lid: int) -> None:
    from .metadata.http import ApiClient, BadResponse
    from .metadata.sources import Deezer

    api = ApiClient(app.db, app.cfg.user_agent)
    dz = Deezer(api)
    try:
        with ThreadPoolExecutor(5) as ex:  # the client itself keeps to Deezer's 10 a second
            while (r := load(app, lid)) is not None:
                # names first, then covers of those that came with a name
                todo = sorted(((k, x) for k, x in r.items().items() if x.deezer_id and not x.asked), key=lambda t: bool(t[1].title))[:20]
                if not todo:
                    break
                found = list(ex.map(lambda t: dz.track(str(t[1].deezer_id)), todo))
                with _lock:
                    if (r := load(app, lid)) is None:  # removed meanwhile
                        break
                    items = r.items()
                    for (k, _), c in zip(todo, found, strict=True):
                        if (x := items.get(k)) is None:
                            continue
                        x.asked = True
                        if c is None or not c.title or not c.artists:
                            continue
                        x.cover = x.cover or c.cover_url
                        if not x.title:
                            x.title, x.artists, x.isrc, x.explicit, x.album, x.year = c.title, c.artists, c.isrc, c.explicit, c.album, c.year
                            x.duration_ms = x.duration_ms or c.duration_ms
                    _save(app, r)
        _failed.pop(lid, None)
    except (httpx.HTTPError, BadResponse) as e:
        log.info("shared names: %r", e)
        _failed[lid] = time.monotonic()
    except Exception:
        log.exception("shared names")
        _failed[lid] = time.monotonic()
    finally:
        api.http.close()
        with _lock:
            _filling.discard(lid)


# ---------------------------------------------------------------- the page

def in_library(app: App, s, items: dict[int, Item]) -> dict[int, str]:
    find = song_finder(s, app.user_id, lambda f: not f.deleted and (app.cfg.lib_root / f.path_rel).exists())
    return {k: tid for k, x in items.items()
            if (tid := find(x.title, x.artists, x.duration_ms, x.isrc, str(x.deezer_id) if x.deezer_id else None))}


def _asked(app: App, s, r: Received) -> dict[int, IngestItem]:
    """key → the latest search of «Добавить»"""
    out = {}
    for it in s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "search",
                                                 IngestItem.canon_json["extra"]["shared_key"].as_integer().is_not(None))
                        .order_by(IngestItem.created_at)):
        out[int(it.canon_json["extra"]["shared_key"])] = it
    mine = r.items()
    return {k: it for k, it in out.items() if k in mine}


def _playlist(app: App, s, r: Received) -> Playlist | None:
    p = s.get(Playlist, r.playlist_id) if r.playlist_id else None
    return p if p is not None and not p.deleted and p.user_id == app.user_id else None


def card(app: App, s, r: Received) -> dict:
    items = list(r.items().values())
    return {"id": r.id, "kind": r.kind, "name": r.name, "count": len(items), "created_at": r.created_at,
            "title": items[0].title if len(items) == 1 else "", "covers": _covers(items),
            "playlist_id": r.playlist_id if _playlist(app, s, r) else None}


def _covers(items: list[Item]) -> list[str]:
    return list(dict.fromkeys(x.cover for x in items if x.cover))[:4]


def view(app: App, s, r: Received) -> dict:
    from .api.library import query_tracks

    items = r.items()
    have, asked = in_library(app, s, items), _asked(app, s, r)
    rows = {t["id"]: t for t in query_tracks(s, app.user_id, (Track.id.in_(list(have.values())),))} if have else {}
    tracks = []
    for n, (k, x) in enumerate(items.items(), 1):
        it = asked.get(k) if k not in have else None
        tracks.append({"deezer_id": k, "position": n, "title": x.title, "artists": x.artists, "album": x.album, "duration_ms": x.duration_ms,
                       "explicit": x.explicit, "preview": None, "cover": x.cover, "track_id": have.get(k), "in_library": k in have,
                       "track": rows.get(have.get(k, "")), "gone": not x.title and x.asked,
                       "status": it.status if it else None, "reason": "; ".join(it.reasons_json or []) if it else None})
    return {**card(app, s, r), "tracks": tracks, "parts": r.parts, "missing_parts": [p for p in range(1, r.parts + 1) if p not in r.got],
            "unnamed": sum(not x.title and not x.asked for x in items.values()), "file": r.path is not None, "adding": r.id in _adding,
            "filling": r.id in _filling, "silent": r.id in _failed}


# ---------------------------------------------------------------- one track to listen to / all of them into the library

def from_file(app: App, r: Received, x: Item, preview: bool) -> str | None:
    """The track out of the .hearth file; None = the file is not there any more or is another one: it is searched."""
    if r.path is None or x.file is None:
        return None
    try:
        a = share.read_file(Path(r.path))
        return share.take_from_file(app, Path(r.path), a, x.file, preview) if a.id == r.id else None
    except ShareError:
        return None
    except Exception as e:
        log.warning("shared file, track %s: %r", x.file, e)
        return None


def _heard(app: App, key: int) -> str | None:
    """Listened to from this page and still in the «Поток» cache: that very file joins the library."""
    from .recs import cache

    with app.db.session() as s:
        it = s.scalar(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "listen", IngestItem.status == "done",
                                               IngestItem.canon_json["extra"]["listen_dz"].as_integer() == key)
                      .order_by(IngestItem.created_at.desc()).limit(1))
        t = s.get(Track, it.track_id) if it is not None and it.track_id else None
        if t is None or t.deleted or not t.preview:
            return None
        tid = t.id
    if not cache.promote(app, tid):
        return None
    return tid


def _place(i: int) -> str:
    """The i-th place of a playlist: known before the tracks are here, so they may come in any order."""
    n = len(DIGITS)
    return f"{DIGITS[i // n // n % n]}{DIGITS[i // n % n]}{DIGITS[i % n]}V"


def put(app: App, where: dict, track_id: str) -> None:
    """A track that came in goes to its place in the playlist (canon.extra["playlist"])."""
    with _lock, app.db.session() as s:
        p = s.get(Playlist, where.get("id") or "")
        if p is None or p.deleted or p.user_id != app.user_id or s.scalar(select(PlaylistItem.id).where(
                PlaylistItem.playlist_id == p.id, PlaylistItem.track_id == track_id, PlaylistItem.deleted.is_(False)).limit(1)):
            return
        app.writer(s).create(PlaylistItem, id=uuid7(), playlist_id=p.id, track_id=track_id, position_key=where["key"], added_at=now_ms())


def add(app: App, lid: int, keys: list[int] | None, done) -> str | None:
    """Into the library, all or only `keys`; a whole playlist also becomes a playlist here (its id is returned).
    `done()`: something has changed, the searches may start."""
    from .ingest.pipeline import new_item

    with _lock:
        if (r := load(app, lid)) is None:
            raise ShareError("Этого списка уже нет")
        if lid in _adding:
            return r.playlist_id
        items, whole = r.items(), keys is None
        with app.db.session() as s:
            have = in_library(app, s, items)
            busy = {k for k, it in _asked(app, s, r).items() if it.status in UNFINISHED or it.status == "review"}
            pl = _playlist(app, s, r)
            fresh = whole and r.kind == "playlist" and pl is None
            if fresh:
                pl = app.writer(s).create(Playlist, id=uuid7(), user_id=app.user_id, name=r.name or "Плейлист друга", description="", created_at=now_ms())
            pid = pl.id if pl is not None else None
        if fresh:
            r.playlist_id = pid
            _save(app, r)
        places = {k: {"id": pid, "key": _place(i)} for i, k in enumerate(items, 1)} if pid else {}
        if fresh:
            for k in items:  # in order: the same track twice in the list stays at its first place
                if k in have:
                    put(app, places[k], have[k])
        want = [k for k in items if items[k].title and k not in have and k not in busy and (whole or k in keys)]
        _adding.add(lid)

    def run() -> None:
        from .metadata.matcher import Matcher

        asked = now_ms()
        try:
            came = []
            for k in want:
                x = items[k]
                if (tid := _heard(app, k) or from_file(app, r, x, preview=False)) is not None:
                    came.append(tid)
                    if k in places:
                        put(app, places[k], tid)
                else:
                    c = share.canon_of(x, shared_key=k, **({"playlist": places[k]} if k in places else {}))
                    new_item(app, c.query_text, origin="search", canon=c, asked_at=asked)
        except Exception:
            log.exception("shared add")
        finally:
            with _lock:
                _adding.discard(lid)
            done()
        for tid in came:  # lyrics, MBID: after the tracks are there
            try:
                Matcher(app).enrich(tid)
            except Exception as e:
                log.info("shared enrich: %r", e)
    threading.Thread(target=run, name="shared-add", daemon=True).start()
    return pid
