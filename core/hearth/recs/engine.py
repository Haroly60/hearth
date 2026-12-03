"""Recommendations (SPEC §9) and «Поток» (SPEC §10), first version.

Signals available now: listening affinity (stats.metrics), likes, Deezer related artists / artist radio /
top tracks, co-occurrence in public Deezer playlists. Not yet: Last.fm (needs a key), ListenBrainz,
audio embeddings (Essentia/CLAP) — the session "vector" is therefore artist-based.

score = W_COLLAB·co-occurrence + W_RELATED·related/radio + W_AFF·artist affinity − penalties
(recently played, skipped, disliked artist). Weights are hand-set (SPEC §9.2).
"""

from __future__ import annotations

import json
import math
import os
import random
import threading
from collections import Counter, defaultdict
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import IngestItem, Like, PlayEvent, Track
from ..db.ops import now_ms
from ..library.dedup import _title_key, name_key
from ..metadata.http import ApiClient
from ..stats import metrics as m

DZ = "https://api.deezer.com"
W_COLLAB, W_RELATED, W_RADIO, W_AFF = 2.0, 1.0, 0.8, 0.6
CANDIDATES_TTL_MS = 12 * 3_600_000
_CANDIDATES_LOCK = threading.Lock()
HOUR = 3_600_000


# ---------------------------------------------------------------- what we know about the user

@dataclass
class TrackRow:
    id: str
    title: str
    artists: list[str]  # name keys, primary first
    names: list[str]
    isrc: str | None
    deezer_id: int | None
    preview: bool
    liked: int


@dataclass
class Taste:
    tracks: dict[str, TrackRow]
    track_aff: dict[str, float]
    artist_aff: dict[str, float]
    last_played: dict[str, int]  # track id -> ms
    early_skips: Counter = field(default_factory=Counter)  # artist key -> recent early skips
    display: dict[str, str] = field(default_factory=dict)  # artist key -> how the library writes it

    def artist_score(self, key: str) -> float:
        """Affinity squashed to −1..1 so one heavy artist does not drown the rest."""
        return math.tanh(self.artist_aff.get(key, 0.0) / 5)


def load_taste(s: Session, user_id: str, now: int | None = None) -> Taste:
    now = now or now_ms()
    likes = dict(s.execute(select(Like.track_id, Like.value).where(Like.user_id == user_id)).all())
    tracks: dict[str, TrackRow] = {}
    for t in s.scalars(select(Track).where(Track.user_id == user_id, Track.deleted.is_(False))):
        keys = list(dict.fromkeys(k for k in map(name_key, t.artists_json or []) if k))
        tracks[t.id] = TrackRow(t.id, t.title, keys, list(t.artists_json or []), t.isrc, t.deezer_id, t.preview,
                                likes.get(t.id, 0))
    plays, last = [], {}
    skips: Counter = Counter()
    for ev in s.scalars(select(PlayEvent).where(PlayEvent.user_id == user_id)):
        tr = tracks.get(ev.track_id)
        p = m.Play(ev.track_id, ev.started_at, ev.listened_ms, ev.duration_ms, ev.end_reason,
                   tuple(tr.artists) if tr else ())
        plays.append(p)
        last[ev.track_id] = max(last.get(ev.track_id, 0), ev.started_at)
        if m.is_early_skip(p) and now - ev.started_at < 14 * 24 * HOUR and tr and tr.artists:
            skips[tr.artists[0]] += 1
    aff = m.affinity(plays, now, likes)
    artist_aff = dict(aff["artist"])
    # what fills the library is what the user likes too (matters while there are few plays)
    for tr in tracks.values():
        if tr.preview:
            continue
        for i, a in enumerate(tr.artists):
            artist_aff[a] = artist_aff.get(a, 0) + (0.1 if i == 0 else 0.04)
    spell: dict[str, Counter] = defaultdict(Counter)
    for tr in tracks.values():
        for k, n in zip(tr.artists, tr.names, strict=False):
            spell[k][n] += 1
    display = {k: c.most_common(1)[0][0] for k, c in spell.items()}
    return Taste(tracks, aff["track"], artist_aff, last, skips, display)


def recency_penalty(last: int | None, now: int) -> float:
    if not last:
        return 0.0
    h = (now - last) / HOUR
    return 3.0 if h < 2 else 1.5 if h < 12 else 0.5 if h < 48 else 0.0


# ---------------------------------------------------------------- Deezer graph (cached)

class Graph:
    def __init__(self, app: App):
        self.api = ApiClient(app.db, app.cfg.user_agent)

    def get(self, path: str, **params) -> dict:
        return self.api.get_json(f"{DZ}{path}", params or None) or {}

    def artist_ids(self, taste: Taste) -> dict[str, int]:
        """name key -> Deezer artist id, from the (cached) track lookups of matched tracks."""
        out: dict[str, int] = {}
        for tr in taste.tracks.values():
            if not tr.deezer_id or not tr.artists or tr.artists[0] in out:
                continue
            a = self.get(f"/track/{tr.deezer_id}").get("artist") or {}
            if a.get("id") and name_key(a.get("name", "")) == tr.artists[0]:
                out[tr.artists[0]] = a["id"]
        return out

    def related(self, artist_id: int, limit: int = 10) -> list[dict]:
        return (self.get(f"/artist/{artist_id}/related", limit=limit).get("data") or [])[:limit]

    def top(self, artist_id: int, limit: int = 5) -> list[dict]:
        return (self.get(f"/artist/{artist_id}/top", limit=limit).get("data") or [])[:limit]

    def radio(self, artist_id: int) -> list[dict]:
        return self.get(f"/artist/{artist_id}/radio", limit=25).get("data") or []

    def playlists_with(self, artist: str, title: str, limit: int = 4) -> list[int]:
        res = self.get("/search/playlist", q=f"{artist} {title}", limit=limit).get("data") or []
        return [p["id"] for p in res[:limit] if p.get("nb_tracks", 0) <= 400]

    def playlist_tracks(self, pid: int) -> list[dict]:
        return self.get(f"/playlist/{pid}/tracks", limit=200).get("data") or []


# ---------------------------------------------------------------- new candidates (not in the library)

def _in_library_index(taste: Taste) -> tuple[set, set, set]:
    isrcs = {t.isrc.upper() for t in taste.tracks.values() if t.isrc}
    dz = {t.deezer_id for t in taste.tracks.values() if t.deezer_id}
    titles = {(_title_key(t.title), t.artists[0]) for t in taste.tracks.values() if t.artists}
    return isrcs, dz, titles


def candidates(app: App, refresh: bool = False, graph: Graph | None = None) -> list[dict]:
    """Ranked Deezer tracks the user does not have. Cached in reports/ for 12 h."""
    path = app.cfg.data_dir / "reports" / "recs_candidates.json"
    with _CANDIDATES_LOCK:  # the flow thread and «Новые находки» both rebuild it: one at a time
        if not refresh:
            d = _read_candidates(path)
            if d is not None and now_ms() - d.get("at", 0) < CANDIDATES_TTL_MS:
                return d["items"]
        return _build_candidates(app, path, graph)


def _read_candidates(path) -> dict | None:
    """None when missing or unreadable (an empty / cut file from an interrupted write is rebuilt, not raised)."""
    try:
        d = json.loads(path.read_text())
        return d if isinstance(d, dict) and isinstance(d.get("items"), list) else None
    except (OSError, ValueError):
        return None


def _build_candidates(app: App, path, graph: Graph | None) -> list[dict]:
    g = graph or Graph(app)
    with app.db.session() as s:
        taste = load_taste(s, app.user_id)
    ids = g.artist_ids(taste)
    seeds = sorted((k for k in ids if taste.artist_aff.get(k, 0) > 0), key=lambda k: -taste.artist_aff[k])[:15]
    isrcs, dz, titles = _in_library_index(taste)
    score: dict[int, float] = defaultdict(float)
    why: dict[int, set] = defaultdict(set)
    info: dict[int, dict] = {}

    def add(tr: dict, w: float, reason: str) -> None:
        if not tr.get("id") or not tr.get("readable", True):
            return
        a = (tr.get("artist") or {}).get("name", "")
        if (tr.get("isrc") or "").upper() in isrcs or tr["id"] in dz or (_title_key(tr.get("title", "")), name_key(a)) in titles:
            return
        if taste.artist_score(name_key(a)) < -0.3 or taste.early_skips.get(name_key(a), 0) >= 3:
            return  # the user keeps skipping / disliking this artist
        score[tr["id"]] += w
        why[tr["id"]].add(reason)
        info.setdefault(tr["id"], tr)

    for k in seeds:
        aff = max(0.2, taste.artist_score(k))
        for r in g.related(ids[k], 8):
            for tr in g.top(r["id"], 3):
                add(tr, W_RELATED * aff, f"похоже на {taste.display.get(k, k)}")
        for tr in g.radio(ids[k])[:15]:
            add(tr, W_RADIO * aff, f"радио {taste.display.get(k, k)}")
    # co-occurrence in public playlists around the most loved tracks
    top_tracks = sorted((t for t in taste.tracks.values() if not t.preview and t.names),
                        key=lambda t: -(taste.track_aff.get(t.id, 0) + 2 * (t.liked > 0)))[:6]
    for t in top_tracks:
        pls = g.playlists_with(t.names[0], t.title)
        cooc: Counter = Counter()
        for pid in pls:
            for tr in g.playlist_tracks(pid):
                cooc[tr.get("id")] += 1
                info.setdefault(tr.get("id"), tr)
        for tid, c in cooc.items():
            if c >= 2 and tid in info:
                add(info[tid], W_COLLAB * c / max(1, len(pls)), f"рядом с «{t.title}» в плейлистах")
    # artists the user already likes get a bump; one artist at most 3 times in the top
    for tid in list(score):
        a = name_key((info[tid].get("artist") or {}).get("name", ""))
        score[tid] += W_AFF * max(0.0, taste.artist_score(a))
    ranked, per_artist = [], Counter()
    for tid in sorted(score, key=lambda t: -score[t]):
        tr = info[tid]
        a = (tr.get("artist") or {}).get("name", "")
        if per_artist[name_key(a)] >= 3:
            continue
        per_artist[name_key(a)] += 1
        ranked.append({"deezer_id": tid, "title": tr.get("title", ""), "artist": a,
                       "album": (tr.get("album") or {}).get("title"),
                       "cover": (tr.get("album") or {}).get("cover_medium"),
                       "duration_ms": (tr.get("duration") or 0) * 1000, "isrc": tr.get("isrc"),
                       "explicit": tr.get("explicit_lyrics"), "preview": tr.get("preview"),
                       "score": round(score[tid], 3), "why": sorted(why[tid])[:2]})
        if len(ranked) >= 200:
            break
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")  # atomic: a reader never sees a half-written file
    tmp.write_text(json.dumps({"at": now_ms(), "items": ranked}, ensure_ascii=False))
    os.replace(tmp, path)
    return ranked


def fill_buffer(app: App, per_tick: int = 10, graph: Graph | None = None) -> int:
    """Top up the «Поток» cache with confident finds of the best candidates, within its limits (recs/cache.py)."""
    from ..ingest.canon import Canon
    from ..ingest.pipeline import new_item
    from . import cache

    with app.db.session() as s:
        flow_items = list(s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id,
                                                             IngestItem.origin == "flow")))
    inflight = sum(1 for it in flow_items if it.status in ("queued", "resolving", "searching", "downloading"))
    tried = {str((it.canon_json or {}).get("deezer_id")) for it in flow_items}
    need = min(per_tick, cache.room(app) - inflight)
    if need <= 0:
        return 0
    queued = 0
    for c in candidates(app, graph=graph):
        if str(c["deezer_id"]) in tried:
            continue
        canon = Canon(title=c["title"], artists=[c["artist"]], duration_ms=c["duration_ms"], isrc=c.get("isrc"),
                      explicit=c.get("explicit"), album=c.get("album"), deezer_id=str(c["deezer_id"]),
                      preview=c.get("preview"), source="deezer")
        new_item(app, canon.query_text, origin="flow", canon=canon)
        queued += 1
        if queued >= need:
            break
    return queued


# ---------------------------------------------------------------- radio and «Поток»

def _pick(scored: list[tuple[float, str]], n: int, taste: Taste, rng: random.Random, temp: float = 0.7,
          avoid_artists: list[str] | None = None) -> list[str]:
    """Weighted sampling without replacement; the same artist never twice in a row."""
    # the same song twice (two files not merged yet) counts once
    seen_song: set[tuple] = set()
    pool = []
    for sc, tid in scored:
        t = taste.tracks[tid]
        key = (_title_key(t.title), (t.artists or [""])[0])
        if key not in seen_song:
            seen_song.add(key)
            pool.append((sc, tid))
    out: list[str] = []
    prev = list(avoid_artists or [])
    while pool and len(out) < n:
        ok = [(sc, tid) for sc, tid in pool if not prev or taste.tracks[tid].artists[:1] != prev[-1:]]
        # soft rule: a different artist only while it is not much worse (a wave BY an artist repeats it)
        if not ok or max(sc for sc, _ in ok) < max(sc for sc, _ in pool) - 1.5:
            ok = pool
        mx = max(sc for sc, _ in ok)
        weights = [math.exp((sc - mx) / temp) for sc, _ in ok]
        sc, tid = rng.choices(ok, weights)[0]
        pool.remove((sc, tid))
        out.append(tid)
        prev.append((taste.tracks[tid].artists or [""])[0])
    return out


def radio(app: App, track_id: str, n: int = 25, graph: Graph | None = None, seed: int | None = None) -> list[str]:
    """«Радио по треку»: the seed, then library (and buffer) tracks of the same / related artists."""
    g = graph or Graph(app)
    now = now_ms()
    with app.db.session() as s:
        taste = load_taste(s, app.user_id, now)
    if track_id not in taste.tracks:
        return []
    seed_t = taste.tracks[track_id]
    ids = g.artist_ids(taste)
    related: set[str] = set()
    for a in seed_t.artists[:2]:
        if a in ids:
            related |= {name_key(r.get("name", "")) for r in g.related(ids[a], 20)}
    scored = []
    for t in taste.tracks.values():
        if t.id == track_id or not t.artists:
            continue
        same = bool(set(t.artists) & set(seed_t.artists))
        rel = bool(set(t.artists) & related)
        sc = 2.5 * same + 2.0 * rel + 0.8 * taste.artist_score(t.artists[0]) + 0.3 * math.tanh(taste.track_aff.get(t.id, 0))
        sc += 0.6 * (t.liked > 0) - 2.0 * (t.liked < 0) - recency_penalty(taste.last_played.get(t.id), now)
        sc -= 0.8 * taste.early_skips.get(t.artists[0], 0)
        if same or rel or sc > 0.5:
            scored.append((sc, t.id))
    rng = random.Random(seed)
    picked = _pick(sorted(scored, reverse=True)[:150], n - 1, taste, rng, avoid_artists=seed_t.artists[:1])
    return [track_id, *picked]


@dataclass
class FlowSession:
    novelty: float = 0.3  # 0 = only familiar, 1 = only new (buffer)
    only_liked: bool = False
    exclude: list[str] = field(default_factory=list)  # already played / queued in this session
    feedback: list[dict] = field(default_factory=list)  # {track_id, event: skip|finish|like|dislike}
    seed: dict | None = None  # wave "by": {"kind": "artist", "name"} | {"kind": "album"|"track", "id"}


def seed_artists(app: App, taste: Taste, seed: dict | None, graph: Graph | None = None) -> tuple[set[str], set[str]]:
    """(the seed's own artists, artists Deezer calls related) for a wave by artist / album / track."""
    if not seed:
        return set(), set()
    own: set[str] = set()
    if seed.get("kind") == "artist":
        own.add(name_key(seed.get("name", "")))
    elif seed.get("kind") == "track" and seed.get("id") in taste.tracks:
        own |= set(taste.tracks[seed["id"]].artists[:2])
    elif seed.get("kind") == "album":
        with app.db.session() as s:
            for arts in s.scalars(select(Track.artists_json).where(Track.album_id == seed.get("id"),
                                                                    Track.deleted.is_(False))):
                own |= {k for k in map(name_key, (arts or [])[:2]) if k}
    related: set[str] = set()
    try:
        g = graph or Graph(app)
        ids = g.artist_ids(taste)
        for a in list(own)[:3]:
            if a in ids:
                related |= {name_key(r.get("name", "")) for r in g.related(ids[a], 20)}
    except Exception:  # offline: the wave still works on the seed's own artists
        pass
    return own, related - own


def flow_batch(app: App, sess: FlowSession, n: int = 15, seed: int | None = None, graph: Graph | None = None) -> list[str]:
    """Next portion of «Поток»: familiar from the library, new from the «Предпрослушивание» buffer.
    Session reaction: an early skip pushes away from that artist, a like / full listen pulls towards it."""
    now = now_ms()
    with app.db.session() as s:
        taste = load_taste(s, app.user_id, now)
    push: dict[str, float] = defaultdict(float)
    for f in sess.feedback:
        t = taste.tracks.get(f.get("track_id"))
        if not t or not t.artists:
            continue
        w = {"skip": -1.5, "dislike": -3.0, "finish": 0.6, "like": 1.2}.get(f.get("event"), 0.0)
        push[t.artists[0]] += w
    own, rel = seed_artists(app, taste, sess.seed, graph)
    from .cache import played_ids

    with app.db.session() as s:
        excl = set(sess.exclude) | played_ids(s)  # a cached find is offered once
    fam, new = [], []
    for t in taste.tracks.values():
        if t.id in excl or not t.artists or t.liked < 0:
            continue
        sc = (0.9 * taste.artist_score(t.artists[0]) + 0.5 * math.tanh(taste.track_aff.get(t.id, 0))
              + 0.7 * (t.liked > 0) + push.get(t.artists[0], 0.0) - recency_penalty(taste.last_played.get(t.id), now)
              - 0.4 * taste.early_skips.get(t.artists[0], 0))
        if own or rel:
            sc += 2.2 * bool(set(t.artists) & own) + 1.2 * bool(set(t.artists) & rel) - 1.0 * (not set(t.artists) & (own | rel))
        if t.preview:
            new.append((sc, t.id))
        elif not sess.only_liked or t.liked > 0:
            fam.append((sc, t.id))
    rng = random.Random(seed)
    fam_pick = _pick(sorted(fam, reverse=True)[:300], n, taste, rng)
    new_pick = _pick(sorted(new, reverse=True), n, taste, rng)
    out: list[str] = []
    for _ in range(n):
        new_ok = sess.novelty > 0 and not sess.only_liked
        use_new = new_ok and new_pick and (not fam_pick or rng.random() < sess.novelty)
        src = new_pick if use_new else fam_pick
        if not src:
            break
        out.append(src.pop(0))
    return out


def react(app: App, track_id: str, action: str) -> str:
    """How a cached «Поток» find went. Only like / «Добавить» put it into the library (decision 2026-12-02):
    finishing it is not a decision. Early skip / dislike drop it from the cache at once; the rest stays
    there (heard, LRU goes for it first) and is listed in the «Поток» history."""
    from . import cache

    with app.db.session() as s:
        t = s.get(Track, track_id)
        if t is None or t.user_id != app.user_id or t.deleted or not t.preview:
            return "noop"
    if action in ("like", "add"):
        cache.heard(app, track_id, "like" if action == "like" else "finish")
        return "added" if cache.promote(app, track_id) else "noop"
    cache.heard(app, track_id, action)
    if action in ("skip", "dislike"):
        cache.evict(app, track_id)
        with app.db.session() as s:
            t = s.get(Track, track_id)
            return "removed" if t is None or t.deleted else "heard"
    return "heard"
