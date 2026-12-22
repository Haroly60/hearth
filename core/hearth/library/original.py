"""«Найти оригинал» for a release that came from a re-upload (owner 2026-12-22): a song downloaded from somebody's
YouTube channel kept the video's title, the channel as the artist and the video's picture as the cover — and the
artist's page then showed that channel's videos. Here the album's tracks are looked up in the catalogs by what they
are called now (the user may have fixed the title and the artist first) and, once the user says yes, they become
the store's release: title, artists, album, cover, year. Without a catalog answer the release can still be let go
by the track's own tags. Either way the link to the uploader's channel is dropped (the video id stays: a lost file
is fetched by it again)."""

from __future__ import annotations

import json

from sqlalchemy import select

from ..context import App
from ..db.models import Album, File, Track


def yt_note(t: Track) -> dict | None:
    try:
        n = json.loads(t.match_note or "null")
    except ValueError:
        return None
    return n if isinstance(n, dict) and n.get("source") == "youtube" else None


def anchored(t: Track) -> bool:
    """Came from a YouTube video and still carries the uploader's channel."""
    n = yt_note(t)
    return bool(n and n.get("yt_channel"))


def _tracks(s, app: App, album_id: str) -> list[Track]:
    return list(s.scalars(select(Track).where(Track.user_id == app.user_id, Track.album_id == album_id,
                                              Track.deleted.is_(False), Track.preview.is_(False))
                          .order_by(Track.disc_no, Track.track_no, Track.title)))


def find(app: App, album_id: str) -> list[dict]:
    """[{track_id, title, artists, candidate|None}] — the catalog's best guess for each track, checked by the sound
    against the store's preview where it can be."""
    from ..library.tags import clean_title, strip_artist_prefix
    from ..metadata.matcher import Matcher

    with app.db.session() as s:
        rows = []
        for t in _tracks(s, app, album_id):
            f = s.get(File, t.file_hash) if t.file_hash else None
            audio = (f.sha256_audio, app.cfg.lib_root / f.path_rel) if f else None
            rows.append((t.id, t.title, list(t.artists_json or []), t.duration_ms, audio))
    m = Matcher(app)
    out = []
    for tid, title, artists, dur, audio in rows:
        cand = None
        for k, (t_q, a_q) in enumerate(_readings(title, artists)):
            q, feats = clean_title(strip_artist_prefix(t_q, a_q))
            arts = a_q + [x for x in feats if x.lower() not in {a.lower() for a in a_q}]
            try:
                best = m.best(q or t_q, arts, dur, None, audio)
            except Exception:  # the catalog did not answer: «not found» for now, the user may ask again
                best = None
            if best is not None and best.score >= app.cfg.review_threshold:
                c = best.cand
                if c.source == "deezer" and (full := m.deezer.track(c.source_id)) is not None:
                    c = full
                cand = {"source": c.source, "id": c.source_id, "title": c.title, "artists": c.artists, "album": c.album,
                        "year": c.year, "duration_ms": c.duration_ms, "isrc": c.isrc, "explicit": c.explicit,
                        "cover_url": c.cover_url, "score": round(best.score, 2), "reasons": best.reasons}
            else:
                cand = _from_genius(app, m.api, q or t_q, a_q, own_names=k == 0)
            if cand is not None:
                break
        out.append({"track_id": tid, "title": title, "artists": artists, "duration_ms": dur, "candidate": cand})
    return out


def _readings(title: str, artists: list[str]) -> list[tuple[str, list[str]]]:
    """The track as it is called now; then, for a title still as the video had it («ПОШЛАЯ МОЛЛИ - СПАТЬ С ТОБОЙ» by
    the channel jost), the part before the dash as the artist."""
    import re

    from .tags import split_artists

    out = [(title, artists)]
    m = re.split(r"\s+[-–—]\s+", title, maxsplit=1)
    if len(m) == 2 and m[0].strip() and m[1].strip():
        out.append((m[1].strip(), split_artists(m[0].strip()) or [m[0].strip()]))
    return out


def _from_genius(app: App, api, title: str, artists: list[str], own_names: bool = True) -> dict | None:
    """No store has it (Пошлая Молли is gone from Deezer — that is why it came from YouTube): Genius still knows
    the song — its release (an album, else a single under the song's name), year and cover. The names stay the
    track's own (Genius adds a Latin spelling and a translation in brackets); read from the video's title
    («ПОШЛАЯ МОЛЛИ - СПАТЬ С ТОБОЙ») they are Genius's, without those brackets."""
    from ..metadata.genius import for_app

    try:
        g = for_app(app, api)
        song = g.song(title, artists)
        if not song or not song.get("id"):
            return None
        full = g.song_full(song["id"]) or song
    except Exception:  # Genius cut off / not answering: nothing from it this time
        return None
    if not own_names:
        from ..metadata.genius import _BRACKETS

        title = _BRACKETS.sub("", full.get("title") or title).strip() or title
        pa = _BRACKETS.sub("", (full.get("primary_artist") or {}).get("name") or "").strip()
        feat = [_BRACKETS.sub("", x.get("name") or "").strip() for x in full.get("featured_artists") or []]
        artists = [a for a in [pa, *feat] if a] or artists
    from ..metadata.genius import real_pic

    album = full.get("album") or {}
    date = full.get("release_date") or ""
    year = int(date[:4]) if date[:4].isdigit() else None
    return {"source": "genius", "id": str(song["id"]), "title": title, "artists": artists,
            "album": album.get("name") or title, "year": year, "duration_ms": 0, "isrc": None, "explicit": None,
            "cover_url": real_pic(album.get("cover_art_url")) or real_pic(full.get("song_art_image_url")), "score": 0.0,
            "reasons": ["в магазинах нет, релиз и обложка — с Genius"]}


def apply(app: App, album_id: str, picks: list[dict], plain: bool = False) -> str | None:
    """picks: candidates from find() by track_id — those tracks become the store's. plain: the album's other
    anchored tracks are let go by their own tags (album = the song for a single, its artists). Returns the album
    the first track is on now (the page goes there)."""
    from ..metadata.matcher import Matcher
    from ..metadata.sources import Candidate
    from .scanner import ALBUM_LOCK

    m = Matcher(app)
    by = {p["track_id"]: p for p in picks if p.get("track_id") and p.get("id")}
    done: list[str] = []
    with ALBUM_LOCK, app.db.session() as s:
        w = app.writer(s)
        tracks = _tracks(s, app, album_id)
        for t in tracks:
            p = by.get(t.id)
            if p is None:
                continue
            c = Candidate(source=p["source"], source_id=str(p["id"]), title=p["title"], artists=p["artists"],
                          duration_ms=p.get("duration_ms") or t.duration_ms, album=p.get("album"), isrc=p.get("isrc"),
                          explicit=p.get("explicit"), cover_url=p.get("cover_url"), year=p.get("year"))
            if c.source == "deezer":
                c = m.deezer.track(c.source_id) or c
            note = {k: p.get(k) for k in ("source", "id", "title", "artists", "album", "duration_ms", "isrc", "cover_url")}
            if (yt := yt_note(t)) and yt.get("yt_id"):
                note["yt_id"] = yt["yt_id"]  # where the sound came from, without the channel
            m.apply_candidate(s, w, t, c, 1.0, {**note, "reasons": ["оригинал вместо перезалива (выбрал владелец)"]})
            w.update(t, match_status="manual")
            done.append(t.id)
        if plain:
            left = [t for t in tracks if t.id not in done and anchored(t)]
            for t in left:
                n = yt_note(t) or {}
                w.update(t, match_note=json.dumps({"source": "youtube", "yt_id": n.get("yt_id"), "free": True}),
                         match_status="manual")
            album = s.get(Album, album_id)
            if left and album is not None and not album.deleted:
                rest = [t for t in tracks if t.id not in done]
                upd = {"artists_json": list(rest[0].artists_json or album.artists_json)}
                if len(rest) == 1:  # a single: called as its song
                    upd["title"] = rest[0].title
                w.update(album, **upd)
        s.commit()
        first = s.get(Track, tracks[0].id) if tracks else None
        to = first.album_id if first is not None else None
    for tid in done:
        try:
            m.enrich(tid)  # the lyrics under the right name
        except Exception:
            pass
    return to
