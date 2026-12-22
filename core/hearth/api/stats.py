from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import shared
from ..context import App
from ..db.ids import uuid7
from ..db.models import PlayEvent
from ..recs.graph import genre_label
from .deps import get_app, get_session

router = APIRouter()


class PlayEventBody(BaseModel):
    id: str | None = None  # client-made, so a re-sent offline event is not counted twice
    track_id: str
    started_at: int
    listened_ms: int
    duration_ms: int
    end_reason: Literal["finished", "skipped", "stopped", "next_auto"]
    source: str = "library"
    context_id: str | None = None


def _owned(s: Session, album_id: str) -> bool:
    """Some of the album is in the library (not only the «Поток» cache): «Недавно играло» shows it as an album."""
    from sqlalchemy import select

    from ..db.models import Track

    return s.scalar(select(Track.id).where(Track.album_id == album_id, Track.deleted.is_(False),
                                           Track.preview.is_(False)).limit(1)) is not None


@router.post("/play_events")
def play_event(body: PlayEventBody, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    data = body.model_dump()
    eid = data.pop("id") or uuid7()
    if s.get(PlayEvent, eid) is None:
        app.writer(s).create(PlayEvent, id=eid, user_id=app.user_id, device_id=app.identity.device_id, **data)
    return {"ok": True}


@router.get("/stats/tracks")
def track_stats(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Per-track listens (≥30 s or to the end) and the last time it was played, most recent first.
    Used by the artist page («Сначала любимые») and the «Поток» sphere (recent covers)."""
    from sqlalchemy import select

    from ..stats import metrics as m

    rows = s.execute(
        select(PlayEvent.track_id, PlayEvent.started_at, PlayEvent.listened_ms, PlayEvent.end_reason)
        .where(PlayEvent.user_id == app.user_id)
    ).all()
    counts = m.track_counts(m.Play(tid, at, ms, 0, end) for tid, at, ms, end in rows)
    ranked = sorted(counts.items(), key=lambda kv: -kv[1][1])
    from .deps import fast_json

    return fast_json([{"id": tid, "plays": n, "last": last} for tid, (n, last) in ranked])


@router.get("/stats/home")
def home(days: int = 30, recent_n: int = 12, top_n: int = 3, app: App = Depends(get_app),
         s: Session = Depends(get_session, scope="function")):
    """Recently played contexts (album/playlist/track) and top artists by listening time. The counts are the
    Home widgets' «Сколько показывать» (Настройки → «Расположение»)."""
    recent_n, top_n = max(1, min(recent_n, 60)), max(3, min(top_n, 50))
    from collections import defaultdict

    # light rows: every play event with its whole track and album as ORM objects was 25 000 objects and 30 000
    # JSON reads per call, asked every minute by «Главная» (2026-12-22: 105 ms under the profiler)
    from types import SimpleNamespace as NS

    from sqlalchemy import select

    from ..db.models import Album, Playlist, Track
    from ..db.ops import now_ms

    # every track a play names, also one of another user here (a friend's, heard through «Слушать»)
    played = select(PlayEvent.track_id).where(PlayEvent.user_id == app.user_id)
    tracks = {r.id: r for r in s.execute(select(Track.id, Track.title, Track.artists_json, Track.album_id, Track.preview)
                                         .where(Track.id.in_(played), Track.deleted.is_(False)))}
    albums = {r.id: r for r in s.execute(select(Album.id, Album.title, Album.artists_json, Album.cover_file_hash)
                                         .where(Album.id.in_({t.album_id for t in tracks.values() if t.album_id})))}
    events = []
    for tid, src, ctx, at, ms in s.execute(
            select(PlayEvent.track_id, PlayEvent.source, PlayEvent.context_id, PlayEvent.started_at, PlayEvent.listened_ms)
            .where(PlayEvent.user_id == app.user_id).order_by(PlayEvent.started_at.desc())):
        t = tracks.get(tid)
        if t is not None:
            events.append((NS(source=src, context_id=ctx, started_at=at, listened_ms=ms), t,
                           albums.get(t.album_id) if t.album_id else None))

    recent: list[dict] = []
    seen: set[str] = set()
    for ev, t, alb in events:
        if len(recent) >= recent_n:
            break
        if ev.source == "listen" and (ev.context_id or "").startswith("shared:"):  # what a friend sent
            key = ev.context_id
            if key in seen:
                continue
            got = shared.load(app, int(key[7:])) if key[7:].isdigit() else None
            if got is None:  # removed
                continue
            c = shared.card(app, s, got)
            item = {"kind": "shared", "id": key[7:], "title": c["name"] or c["title"] or "Треки от друга", "subtitle": "От друга",
                    "cover": c["covers"][0] if c["covers"] else None}
        elif ev.source == "listen" and ev.context_id and ":" in ev.context_id and not (alb and _owned(s, alb.id)):
            # an album heard through «Слушать целиком»: back to its page (owner 2026-12-05: the cached track it
            # left behind opened nothing)
            src, _, num = ev.context_id.partition(":")
            key = f"dzalbum:{ev.context_id}"
            item = {"kind": "dzalbum", "id": num, "sc": src == "sc", "title": alb.title if alb else t.title,
                    "subtitle": ", ".join((alb.artists_json if alb else None) or t.artists_json or []),
                    "cover": alb.cover_file_hash if alb else None}
        elif ev.source in ("album", "listen") and alb is not None:
            key = f"album:{alb.id}"
            item = {"kind": "album", "id": alb.id, "title": alb.title, "subtitle": ", ".join(alb.artists_json or []),
                    "cover": alb.cover_file_hash}
        elif ev.source == "playlist" and ev.context_id:
            pl = s.get(Playlist, ev.context_id)
            if pl is None or pl.deleted:
                continue
            key = f"playlist:{pl.id}"
            item = {"kind": "playlist", "id": pl.id, "title": pl.name, "subtitle": "Плейлист",
                    "cover": pl.cover_hash or (alb.cover_file_hash if alb else None)}
        else:
            key = f"track:{t.id}"
            item = {"kind": "track", "id": t.id, "title": t.title, "subtitle": ", ".join(t.artists_json or []),
                    "cover": alb.cover_file_hash if alb else None, "artists": t.artists_json or [],
                    "album_id": t.album_id,
                    "preview": t.preview}
        if key in seen:
            continue
        seen.add(key)
        item["played_at"] = ev.started_at
        recent.append(item)
    cached = [it["id"] for it in recent if it.get("preview")]
    if cached:  # a «Поток» track not in the library: the UI has no row for it
        from .library import query_tracks

        rows = {r["id"]: r for r in query_tracks(s, app.user_id, (Track.id.in_(cached),), include_preview=True)}
        for it in recent:
            if it.get("preview"):
                it["track"] = rows.get(it["id"])

    def top(since: int | None) -> list[dict]:
        ms: dict[str, int] = defaultdict(int)
        plays: dict[str, int] = defaultdict(int)
        covers: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
        names: dict[str, str] = {}
        for ev, t, alb in events:
            if since and ev.started_at < since:
                continue
            for a in (t.artists_json or [])[:1]:  # credit the primary artist
                k = a.lower()
                names.setdefault(k, a)
                ms[k] += ev.listened_ms
                plays[k] += 1
                if alb and alb.cover_file_hash:
                    covers[k][alb.cover_file_hash] += ev.listened_ms
        ranked = sorted(ms, key=lambda k: ms[k], reverse=True)[:top_n]
        return [{"name": names[k], "listened_ms": ms[k], "plays": plays[k],
                 "cover": avatars.get(name_key(names[k])) or (max(covers[k], key=covers[k].get) if covers[k] else None)}
                for k in ranked]

    from ..library.dedup import artist_covers, name_key

    avatars = artist_covers(s, app.user_id)

    since = now_ms() - days * 86_400_000
    artists = top(since)
    period = f"{days} дней"
    if len(artists) < 3:
        artists, period = top(None), "всё время"
    return {"recent": recent, "top_artists": artists, "top_period": period}


@router.get("/stats")
def stats(days: int = 30, tz: int = 0, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """«Статистика» screen. days=0 → all time. tz = minutes to add to UTC for local hours/days."""
    from collections import Counter, defaultdict

    from sqlalchemy import select

    from ..db.models import Album, Like, Track
    from ..db.ops import now_ms
    from ..library.dedup import artist_covers, name_key
    from ..stats import metrics as m

    avatars = artist_covers(s, app.user_id)

    now = now_ms()
    # light rows, the artist keys once per track: whole ORM objects for every play were 26 000 objects per call
    # (2026-12-22: 102 ms under the profiler)
    from types import SimpleNamespace as NS

    # every track a play names, also one of another user here (a friend's, heard through «Слушать»)
    played = select(PlayEvent.track_id).where(PlayEvent.user_id == app.user_id)
    all_tracks = {r.id: r for r in s.execute(select(Track.id, Track.title, Track.artists_json, Track.album_id,
                                                    Track.duration_ms, Track.genre).where(Track.id.in_(played)))}
    all_albums = {r.id: r for r in s.execute(select(Album.id, Album.title, Album.artists_json, Album.cover_file_hash)
                                             .where(Album.id.in_({t.album_id for t in all_tracks.values() if t.album_id})))}
    tracks: dict = {}
    albums: dict = {}
    names: dict[str, Counter] = defaultdict(Counter)  # artist key -> spellings
    track_keys: dict[str, tuple[tuple[str, ...], list[tuple[str, str]]]] = {}  # id -> (artist keys, (key, spelling))
    plays_all: list[tuple[m.Play, NS]] = []
    for tid, src, at, ms, dur, end in s.execute(
            select(PlayEvent.track_id, PlayEvent.source, PlayEvent.started_at, PlayEvent.listened_ms,
                   PlayEvent.duration_ms, PlayEvent.end_reason)
            .where(PlayEvent.user_id == app.user_id).order_by(PlayEvent.started_at)):
        t = all_tracks.get(tid)
        if t is None:
            continue
        got = track_keys.get(tid)
        if got is None:
            tracks[tid] = t
            if t.album_id and (alb := all_albums.get(t.album_id)) is not None:
                albums[alb.id] = alb
            spell = [(name_key(a), a) for a in t.artists_json or []]
            got = track_keys[tid] = (tuple(dict.fromkeys(k for k, _ in spell)), spell)
        keys, spell = got
        for k, a in spell:
            names[k][a] += 1
        plays_all.append((m.Play(tid, at, ms, dur or t.duration_ms, end, keys, t.genre), NS(source=src, listened_ms=ms)))

    start = now - days * m.DAY_MS if days > 0 else (plays_all[0][0].started_at if plays_all else now)
    cur = [p for p, _ in plays_all if p.started_at >= start]
    prev = [p for p, _ in plays_all if days > 0 and start - days * m.DAY_MS <= p.started_at < start]
    cur_ev = [ev for p, ev in plays_all if p.started_at >= start]

    def artist_name(k: str) -> str:
        return names[k].most_common(1)[0][0] if names[k] else k

    def cover_of(tid: str) -> str | None:
        t = tracks.get(tid)
        a = albums.get(t.album_id) if t and t.album_id else None
        return a.cover_file_hash if a else None

    artist_cover: dict[str, Counter] = defaultdict(Counter)
    for p in cur:
        c = cover_of(p.track_id)
        if c and p.artists:
            artist_cover[p.artists[0]][c] += p.listened_ms

    def track_item(tid: str, ms: int, n: int) -> dict:
        t = tracks[tid]
        return {"id": tid, "title": t.title, "artists": t.artists_json, "cover": cover_of(tid), "ms": ms, "plays": n}

    by_track: dict[str, list[m.Play]] = defaultdict(list)
    for p in cur:
        by_track[p.track_id].append(p)
    skipped = []
    for tid, ps in by_track.items():
        j = m.judged(ps)
        if len(j) >= 2 and (r := m.skip_rate(j)):
            skipped.append((r, len(j), tid))
    skipped.sort(key=lambda x: (-x[0], -x[1]))

    likes = dict(s.execute(select(Like.track_id, Like.value).where(Like.user_id == app.user_id)).all())
    aff = m.affinity([p for p, _ in plays_all], now, likes)
    sources: dict[str, int] = defaultdict(int)
    for ev in cur_ev:
        sources[ev.source] += ev.listened_ms

    return {
        "period": {"days": days, "start": start, "end": now},
        "totals": {
            "listened_ms": sum(p.listened_ms for p in cur), "plays": len(cur),
            "tracks": len({p.track_id for p in cur}), "artists": len({a for p in cur for a in p.artists}),
            "streak": m.streak([p for p, _ in plays_all], now, tz),
            "prev_listened_ms": sum(p.listened_ms for p in prev) if days > 0 else None,
        },
        "rates": {"retention": m.safe(m.retention(cur)), "skip": m.safe(m.skip_rate(cur)),
                  "early_skip": m.safe(m.early_skip_rate(cur))},
        "hours": m.hours(cur, tz),
        "daily": m.daily(cur, start, now, tz) if days > 0 and days <= 92 else [],
        "top_tracks": [track_item(k, ms, n) for k, ms, n in m.top(cur, lambda p: [p.track_id])],
        "top_artists": [{"name": artist_name(k), "ms": ms, "plays": n,
                         "cover": avatars.get(k) or (artist_cover[k].most_common(1)[0][0] if artist_cover[k] else None)}
                        for k, ms, n in m.top(cur, lambda p: p.artists[:1])],
        "top_albums": [{"id": k, "title": albums[k].title, "artists": albums[k].artists_json,
                        "cover": albums[k].cover_file_hash, "ms": ms, "plays": n}
                       for k, ms, n in m.top(cur, lambda p: [tracks[p.track_id].album_id or ""])
                       if k in albums],
        "top_genres": [{"name": k, "ms": ms, "plays": n} for k, ms, n in m.top(cur, lambda p: [genre_label(p.genre)], 6)],
        "most_skipped": [{**track_item(tid, 0, n), "skip_rate": round(r, 3)} for r, n, tid in skipped[:5]],
        "affinity_artists": [{"name": artist_name(k), "score": round(v, 3)}
                             for k, v in sorted(aff["artist"].items(), key=lambda kv: -kv[1])[:8] if v > 0],
        "sources": dict(sorted(sources.items(), key=lambda kv: -kv[1])),
    }
