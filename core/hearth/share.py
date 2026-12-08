"""«Поделиться» (owner 2026-12-08): songs for a friend through any messenger. No network between the two computers, no
accounts, VPN or not, the friend may be offline.

* a link: a line of text with the list of the songs and, where it is known, which version each file is (YouTube,
  SoundCloud, the mirror). The friend's Hearth finds them itself and tries that very version first.
* a .hearth file: a zip with the files themselves, their titles and covers, for what is not on the internet.

Both come from outside and are not trusted: addresses are put together here from checked parts, sizes are limited, names
inside the archive are never used as paths. Nothing is added before «Добавить»."""

from __future__ import annotations

import base64
import json
import re
import shutil
import zipfile
import zlib
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from .context import App
from .db.ids import uuid7
from .db.models import Album, Cover, File, Track
from .db.ops import now_ms
from .gifts import MAX_COVER, GiftTrack, add_file, describe
from .library.dedup import same_song

MAX_TRACKS = 500
MAX_TEXT = 3900  # one Telegram message holds 4096 characters
MAX_LIST = 4 << 20  # the list, unpacked
MAX_FILE = 1 << 30  # one track
LINK = re.compile(r"hearth:1:([A-Za-z0-9_-]+)")
_YT = re.compile(r"[A-Za-z0-9_-]{11}")
_SC = re.compile(r"https://soundcloud\.com/([\w-]+/[\w-]+)")  # without «/s-…»: that is the key of a private track
_HP = re.compile(r"https://(dl\w{0,8})\.hitparad\.fm/([A-Za-z0-9+=_-]{1,400})")


class ShareError(RuntimeError):
    """What to tell the user."""


# ---------------------------------------------------------------- which version the file is

def _version(s: Session, t: Track) -> list | None:
    from .complaints import _installed

    it = _installed(s, t.id)
    c = (it.candidate_json if it else None) or {}
    src, cid, url = c.get("source"), str(c.get("id") or ""), c.get("url") or ""
    if src == "youtube" and _YT.fullmatch(cid):
        return ["y", cid]
    if src == "soundcloud" and cid.isdigit() and (m := _SC.fullmatch(url)):
        return ["s", cid, m[1]]
    if src == "hitparad" and cid.isdigit() and (m := _HP.fullmatch(url)):
        return ["h", cid, m[1], m[2]]
    return None


def _candidate(v: object, title: str, artists: list[str], ms: int) -> dict | None:
    """Back to a source's candidate; anything that does not look exactly right is dropped (then it is simply searched)."""
    if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
        return None
    match v:
        case ["y", cid] if _YT.fullmatch(cid):
            src, url = "youtube", f"https://music.youtube.com/watch?v={cid}"
        case ["s", cid, path] if re.fullmatch(r"\d{1,20}", cid, re.A) and _SC.fullmatch(url := f"https://soundcloud.com/{path}"):
            src = "soundcloud"
        case ["h", cid, host, tail] if re.fullmatch(r"\d{1,20}", cid, re.A) and _HP.fullmatch(url := f"https://{host}.hitparad.fm/{tail}"):
            src = "hitparad"
        case _:
            return None
    return {"source": src, "id": cid, "title": title, "artists": artists, "duration_ms": ms, "url": url, "extra": {"url": url}}


# ---------------------------------------------------------------- the link

class Song(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    artists: list[str] = Field(min_length=1, max_length=30)
    duration_ms: int = Field(ge=0, le=86_400_000)
    isrc: str | None = Field(None, max_length=20)
    deezer_id: int | None = None
    explicit: bool | None = None
    album: str | None = Field(None, max_length=300)
    year: int | None = None
    version: list | None = None


def make_link(app: App, track_ids: list[str], name: str) -> str:
    """The message to send. `name`: the album / playlist, «» for tracks."""
    with app.db.session() as s:
        rows = {t.id: (t, a) for t, a in s.execute(select(Track, Album).outerjoin(Album, Album.id == Track.album_id).where(
            Track.id.in_(track_ids), Track.user_id == app.user_id, Track.deleted.is_(False)))}
        got = [rows[i] for i in dict.fromkeys(track_ids) if i in rows]
        if not got:
            raise ShareError("Этих треков уже нет в библиотеке")
        songs = [[t.title[:300], [x[:300] for x in (t.artists_json or ["?"])[:30]], t.duration_ms // 1000, t.isrc or 0, t.deezer_id or 0,
                  t.explicit, a.title[:300] if a else 0, (a.year or 0) if a else 0, _version(s, t) or 0] for t, a in got]
    if len(songs) > MAX_TRACKS:
        raise ShareError(f"За раз можно поделиться {MAX_TRACKS} треками")
    raw = json.dumps([name[:200], songs], ensure_ascii=False, separators=(",", ":")).encode()
    code = base64.urlsafe_b64encode(zlib.compress(raw, 9)).decode().rstrip("=")
    title = name or (f"{', '.join(songs[0][1])} — {songs[0][0]}" if len(songs) == 1 else f"Треки: {len(songs)}")
    return f"{title}\nСкопируй это сообщение целиком и вставь в поиск Hearth:\nhearth:1:{code}"


def read_link(text: str) -> tuple[str, list[Song]]:
    m = LINK.search(text)
    try:
        assert m is not None
        d = zlib.decompressobj()
        raw = d.decompress(base64.urlsafe_b64decode(m[1] + "=" * (-len(m[1]) % 4)), MAX_LIST)
        if not d.eof:
            raise ValueError
        name, rows = json.loads(raw)
        if not isinstance(name, str) or not isinstance(rows, list) or not 0 < len(rows) <= MAX_TRACKS:
            raise ValueError
        return name[:200], [Song(title=r[0], artists=r[1], duration_ms=r[2] * 1000, isrc=r[3] or None, deezer_id=r[4] or None,
                                 explicit=r[5], album=r[6] or None, year=r[7] or None, version=r[8] or None) for r in rows]
    except (AssertionError, ValueError, TypeError, IndexError, KeyError, RecursionError, zlib.error) as e:  # ValidationError is a ValueError
        raise ShareError("Ссылка скопирована не целиком. Скопируй сообщение друга ещё раз, от начала до конца") from e


def take_link(app: App, text: str) -> int:
    """Into the search queue, like any other request; how many."""
    from .ingest.canon import Canon
    from .ingest.pipeline import new_item

    _, songs = read_link(text)
    asked, n = now_ms(), 0
    for x, have in zip(songs, _have(app, songs), strict=True):
        if have:
            continue
        c = Canon(x.title, x.artists, duration_ms=x.duration_ms, isrc=x.isrc, explicit=x.explicit, album=x.album, year=x.year,
                  deezer_id=str(x.deezer_id) if x.deezer_id else None, source="share")
        if (v := _candidate(x.version, x.title, x.artists, x.duration_ms)) is not None:
            c.extra.update(prefer=v, shared=True)
        new_item(app, c.query_text, origin="search", canon=c, asked_at=asked)
        n += 1
    return n


def _have(app: App, songs: list[Song] | list[GiftTrack]) -> list[bool]:
    with app.db.session() as s:
        return [same_song(s, app.user_id, x.title, x.artists, x.duration_ms, x.isrc, str(x.deezer_id) if x.deezer_id else None,
                          lambda f: not f.deleted and (app.cfg.lib_root / f.path_rel).exists()) is not None for x in songs]


# ---------------------------------------------------------------- the file

def make_file(app: App, track_ids: list[str], name: str, path: Path) -> dict:
    if path.suffix != ".hearth":
        path = path.with_name(path.name + ".hearth")
    with app.db.session() as s:
        tracks = describe(s, app, track_ids)
        files = {h: app.cfg.lib_root / p for h, p in s.execute(
            select(File.sha256_audio, File.path_rel).where(File.sha256_audio.in_([t.sha for t in tracks])))}
        covers = {h: app.cfg.covers_dir / p for h, p in s.execute(
            select(Track.file_hash, Cover.path_rel).join(Album, Album.id == Track.album_id).join(Cover, Cover.hash == Album.cover_file_hash)
            .where(Track.file_hash.in_(list(files)), Track.user_id == app.user_id, Track.deleted.is_(False)))}
    if not tracks:
        raise ShareError("Файлов этих треков нет на этом компьютере. Поделись ссылкой")
    if len(tracks) > MAX_TRACKS:
        raise ShareError(f"За раз можно поделиться {MAX_TRACKS} треками")
    part = path.with_name(path.name + ".part")
    try:
        # stored, not packed: audio does not get smaller
        with zipfile.ZipFile(part, "w", zipfile.ZIP_STORED) as z:
            put: dict[Path, str] = {}
            rows = []
            for i, t in enumerate(tracks):
                z.write(files[t.sha], f"{i}.{t.ext}")
                c = covers.get(t.sha)
                if c is not None and c not in put and c.exists():
                    put[c] = f"cover{len(put)}"
                    z.write(c, put[c])
                rows.append({**t.model_dump(), "cover": put.get(c) if c else None})
            z.writestr("hearth.json", json.dumps({"v": 1, "name": name[:200], "tracks": rows}, ensure_ascii=False))
        part.replace(path)
    except OSError as e:
        part.unlink(missing_ok=True)
        raise ShareError("Файл не записался. Проверь, хватает ли места на диске, или выбери другую папку") from e
    return {"path": str(path), "tracks": len(tracks), "missing": len(set(track_ids)) - len(tracks), "size": path.stat().st_size}


def _entry(z: zipfile.ZipFile, name: str, limit: int) -> zipfile.ZipInfo:
    i = z.getinfo(name)
    if i.compress_type != zipfile.ZIP_STORED or i.file_size > limit:  # ours are stored: a «zip bomb» cannot be
        raise ValueError(name)
    return i


def read_file(path: Path) -> tuple[str, list[GiftTrack], list[str | None]]:
    try:
        with zipfile.ZipFile(path) as z:
            d = json.loads(z.read(_entry(z, "hearth.json", MAX_LIST)))
            rows = d["tracks"]
            if not 0 < len(rows) <= MAX_TRACKS:
                raise ValueError
            covers = [r.get("cover") if isinstance(r.get("cover"), str) else None for r in rows]
            tracks = [GiftTrack(**{**r, "cover": bool(c)}) for r, c in zip(rows, covers, strict=True)]
            for i, t in enumerate(tracks):
                _entry(z, f"{i}.{t.ext}", MAX_FILE)
            return str(d.get("name") or "")[:200], tracks, covers
    except FileNotFoundError as e:
        raise ShareError("Файла больше нет на этом месте") from e
    except (zipfile.BadZipFile, KeyError, ValueError, TypeError, AttributeError, OSError, RecursionError, ValidationError) as e:
        raise ShareError("Файл не открылся: он повреждён, скачан не до конца или сделан не в Hearth") from e


def take_from_file(app: App, path: Path, index: int) -> str | None:
    """One track of the file; its id, None = the song is in the library already."""
    _, tracks, covers = read_file(path)
    if not 0 <= index < len(tracks):
        raise ShareError("Такого трека в файле нет")
    t = tracks[index]
    if _have(app, [t])[0]:
        return None
    work = app.cfg.staging_dir / f"share-{uuid7()}"
    work.mkdir(parents=True, exist_ok=True)
    try:
        with zipfile.ZipFile(path) as z:
            f = work / f"track.{t.ext}"
            with z.open(_entry(z, f"{index}.{t.ext}", MAX_FILE)) as src, f.open("wb") as dst:
                shutil.copyfileobj(src, dst, 1 << 20)

            def cover() -> bytes | None:
                try:
                    return z.read(_entry(z, covers[index] or "", MAX_COVER))
                except (KeyError, ValueError):  # the track matters more than its picture
                    return None
            return add_file(app, t, f, cover)
    except ShareError:
        raise
    except Exception as e:
        raise ShareError("не открылся") from e
    finally:
        shutil.rmtree(work, ignore_errors=True)


def preview(app: App, text: str | None, path: Path | None) -> dict:
    if path is not None:
        name, songs, _ = read_file(path)
    else:
        name, songs = read_link(text or "")
    return {"name": name, "size": path.stat().st_size if path is not None else None,
            "tracks": [{"title": x.title, "artists": x.artists, "album": x.album, "duration_ms": x.duration_ms, "have": h}
                       for x, h in zip(songs, _have(app, songs), strict=True)]}
