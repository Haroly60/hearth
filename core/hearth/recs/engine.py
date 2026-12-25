"""Recommendations (SPEC §9) and «Поток» (SPEC §10), first version.

Signals available now: listening affinity (stats.metrics), likes, Deezer related artists / artist radio /
top tracks, co-occurrence in public Deezer playlists. Not yet: ListenBrainz,
audio embeddings (Essentia/CLAP) — the session "vector" is therefore artist-based.

score = W_COLLAB·co-occurrence + W_RELATED·related/radio + W_AFF·artist affinity − penalties
(recently played, skipped, disliked artist). Weights are hand-set (SPEC §9.2).
"""

from __future__ import annotations

import math
import random
import re
import threading
from collections import Counter, defaultdict
from dataclasses import dataclass, field, replace

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import IngestItem, Like, PlayEvent, Track
from ..db.ops import now_ms
from ..library.dedup import _title_key, name_key
from ..metadata.http import ApiClient
from ..stats import metrics as m
from ..textio import read_json, write_json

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
    genre: str | None = None
    album_id: str | None = None
    duration_ms: int | None = None


@dataclass
class Taste:
    tracks: dict[str, TrackRow]
    track_aff: dict[str, float]
    artist_aff: dict[str, float]
    last_played: dict[str, int]  # track id -> ms
    early_skips: Counter = field(default_factory=Counter)  # artist key -> recent early skips
    display: dict[str, str] = field(default_factory=dict)  # artist key -> how the library writes it
    sequence: list[tuple[int, str, bool]] = field(default_factory=list)  # (started_at, artist, not early-skipped)

    offers: dict[str, int] = field(default_factory=dict)  # find -> portions it was put in and not heard (recs/cache.py)
    recent_plays: Counter = field(default_factory=Counter)  # artist key -> judged plays in the same two weeks

    def skip_share(self, key: str) -> float:
        """Early skips among the recent plays, 0..1; a few plays say little. By count alone (until 2026-12-08) the artists
        heard most were pushed down and lost their new tracks: `hearth eval flow`."""
        return self.early_skips.get(key, 0) / (self.recent_plays.get(key, 0) + 3)

    def again(self, tid: str) -> float:
        """Off the score of a find that was offered before: the others get their turn."""
        return 0.7 * min(self.offers.get(tid, 0), 6)

    def tired_of(self, key: str) -> bool:
        return self.early_skips.get(key, 0) >= 3 and self.skip_share(key) >= 0.4

    def artist_score(self, key: str) -> float:
        """Affinity squashed to −1..1 so one heavy artist does not drown the rest."""
        return math.tanh(self.artist_aff.get(key, 0.0) / 5)


def load_taste(s: Session, user_id: str, now: int | None = None, replay: bool = False) -> Taste:
    """`replay` (recs/evaluate.py): as it was at `now` — later plays are unknown, and so are the likes (they have no date)."""
    now = now or now_ms()
    likes = {} if replay else dict(s.execute(select(Like.track_id, Like.value).where(Like.user_id == user_id)).all())
    tracks: dict[str, TrackRow] = {}
    for t in s.scalars(select(Track).where(Track.user_id == user_id, Track.deleted.is_(False))):
        keys = list(dict.fromkeys(k for k in map(name_key, t.artists_json or []) if k))
        tracks[t.id] = TrackRow(t.id, t.title, keys, list(t.artists_json or []), t.isrc, t.deezer_id, t.preview,
                                likes.get(t.id, 0), t.genre, t.album_id, t.duration_ms)
    plays, last = [], {}
    skips: Counter = Counter()
    judged: Counter = Counter()
    seq: list[tuple[int, str, bool]] = []
    wave_last: dict[str, int] = {}
    for ev in s.scalars(select(PlayEvent).where(PlayEvent.user_id == user_id, *((PlayEvent.started_at < now,) if replay else ()))
                        .order_by(PlayEvent.started_at)):
        tr = tracks.get(ev.track_id)
        p = m.Play(ev.track_id, ev.started_at, ev.listened_ms, ev.duration_ms, ev.end_reason,
                   tuple(tr.artists) if tr else ())
        # «Поток» shapes the long-term taste only by replays and skips (decision 2026-12-04): a track the
        # wave picked and the user merely let play is not a choice — counting it made the wave feed itself
        if ev.source == "wave" and not m.is_skip(p):
            prev = wave_last.get(ev.track_id)
            wave_last[ev.track_id] = ev.started_at
            if prev is None or ev.started_at - prev > 6 * HOUR:
                p = None
        if p is not None:
            plays.append(p)
        last[ev.track_id] = max(last.get(ev.track_id, 0), ev.started_at)
        if tr and tr.artists:
            seq.append((ev.started_at, tr.artists[0], not (ev.end_reason == "skipped" and ev.listened_ms < m.EARLY_SKIP_MS)))
        if tr and tr.artists and ev.end_reason != "stopped" and now - ev.started_at < 14 * 24 * HOUR:
            judged[tr.artists[0]] += 1
        if p is not None and m.is_early_skip(p) and now - ev.started_at < 14 * 24 * HOUR and tr and tr.artists:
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
    return Taste(tracks, aff["track"], artist_aff, last, skips, display, seq, judged)


def recency_penalty(last: int | None, now: int) -> float:
    if not last:
        return 0.0
    h = (now - last) / HOUR
    return 3.0 if h < 2 else 1.5 if h < 12 else 0.5 if h < 48 else 0.0


# ---------------------------------------------------------------- Deezer graph (cached)

class Graph:
    def __init__(self, app: App):
        from ..library.hidden import hidden_dz

        self.api = ApiClient(app.db, app.cfg.user_agent)
        # releases hidden as «не этого исполнителя»: their tracks never become candidates (library/hidden.py)
        self.hidden = hidden_dz(app)

    def get(self, path: str, **params) -> dict:
        d = self.api.get_json(f"{DZ}{path}", params or None) or {}
        if self.hidden and isinstance(d.get("data"), list):
            d = {**d, "data": [x for x in d["data"] if not (isinstance(x, dict) and self._hidden(x))]}
        return d

    def _hidden(self, x: dict) -> bool:
        alb = x.get("album")
        return (isinstance(alb, dict) and alb.get("id") in self.hidden) or (x.get("type") == "album" and x.get("id") in self.hidden)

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

    def releases(self, artist_id: int) -> list[dict] | None:
        """The artist's releases, newest first; None = no answer."""
        d = self.api.get_json(f"{DZ}/artist/{artist_id}/albums", {"limit": 100}, cache=False)
        if not isinstance(d, dict) or not isinstance(d.get("data"), list):
            return None
        return sorted((x for x in d["data"] if x.get("id") and x["id"] not in self.hidden),
                      key=lambda x: x.get("release_date") or "", reverse=True)

    def release(self, album_id: int | None) -> dict | None:
        """Not kept in the HTTP cache: a hundred of them per artist, and only a few fields matter (recs/feats.py)."""
        return self.api.get_json(f"{DZ}/album/{album_id}", cache=False) if album_id else None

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


CENSOR_MARKERS = {"clean", "edited", "censored", "radio edit"}
SPEED_MARKERS = {"sped up", "speed up", "spedup", "slowed", "super slowed", "ultra slowed", "nightcore"}


def _is_original(tr: dict) -> bool:
    """A Deezer list entry «Поток» may offer: anything but a censored edit (a «clean» / «edited» title or
    explicit_content_lyrics 3). Remixes, covers, sped up are fine (owner 2026-12-05: as long as they do not
    break the flow — flow_batch ranks them a bit lower and never plays two versions of one song)."""
    from ..metadata.normalize import version_markers

    if tr.get("explicit_content_lyrics") == 3:
        return False
    return not version_markers(f"{tr.get('title', '')} {tr.get('title_version', '')}") & CENSOR_MARKERS


_BRACKETS = re.compile(r"\s*[\(\[][^\)\]]*[\)\]]")


def song_key(title: str, artist: str) -> tuple[str, str]:
    """The song regardless of its version: «Зая», «Зая (Sped Up)», «Зая - Remix» are one song."""
    base = _BRACKETS.sub("", title)
    base = re.split(r"\s+[-–—]\s+", base)[0]
    return (_title_key(base) or _title_key(title), artist)


def version_penalty(title: str) -> float:
    from ..metadata.normalize import version_markers

    m = version_markers(title)
    return 0.6 if m & SPEED_MARKERS else 0.25 if m else 0.0


def candidates(app: App, refresh: bool = False, graph: Graph | None = None) -> list[dict]:
    """Ranked Deezer tracks the user does not have. Cached in reports/ for 12 h."""
    path = app.cfg.data_dir / "reports" / "recs_candidates.json"
    with _CANDIDATES_LOCK:  # the flow thread and «Новые находки» both rebuild it: one at a time
        if not refresh:
            d = _read_candidates(path)
            if d is not None and now_ms() - d.get("at", 0) < CANDIDATES_TTL_MS:
                from ..library.hidden import hidden_dz

                hidden = hidden_dz(app)
                return [c for c in d["items"] if c.get("album_id") not in hidden] if hidden else d["items"]
        return _build_candidates(app, path, graph)


def _read_candidates(path) -> dict | None:
    """None when missing or unreadable (an empty / cut file from an interrupted write is rebuilt, not raised)."""
    try:
        d = read_json(path)
        return d if isinstance(d, dict) and isinstance(d.get("items"), list) else None
    except (OSError, ValueError):
        return None


def _build_candidates(app: App, path, graph: Graph | None) -> list[dict]:
    from . import graph as G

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
        if not tr.get("id") or not tr.get("readable", True) or not _is_original(tr):
            return
        a = (tr.get("artist") or {}).get("name", "")
        if (tr.get("isrc") or "").upper() in isrcs or tr["id"] in dz or (_title_key(tr.get("title", "")), name_key(a)) in titles:
            return
        if taste.artist_score(name_key(a)) < -0.3 or taste.tired_of(name_key(a)):
            return  # the user keeps skipping / disliking this artist
        score[tr["id"]] += w
        why[tr["id"]].add(reason)
        info.setdefault(tr["id"], tr)

    sim = G.build(app, taste)
    for k in seeds:
        aff = max(0.2, taste.artist_score(k))
        for r in g.related(ids[k], 8):
            held = max(0.2, min(1.0, sim.sim(k, name_key(r.get("name", ""))) / 0.8))  # one-way «related» count for less
            for tr in g.top(r["id"], 3):
                add(tr, W_RELATED * aff * held, f"похоже на {taste.display.get(k, k)}")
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
                       "album": (tr.get("album") or {}).get("title"), "album_id": (tr.get("album") or {}).get("id"),
                       "cover": (tr.get("album") or {}).get("cover_medium"),
                       "duration_ms": (tr.get("duration") or 0) * 1000, "isrc": tr.get("isrc"),
                       "explicit": tr.get("explicit_lyrics"), "preview": tr.get("preview"),
                       "score": round(score[tid], 3), "why": sorted(why[tid])[:2]})
        if len(ranked) >= 200:
            break
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json(path, {"at": now_ms(), "items": ranked})  # UTF-8 + atomic (textio: the Windows empty-file bug)
    return ranked


CENTRE_ARTISTS = 4  # of the centre, the heaviest: these are looked up


def find_artist(g: Graph, key: str, name: str) -> int | None:
    """Their Deezer id by the name; the one with the most listeners among namesakes."""
    same = [a for a in g.get("/search/artist", q=name, limit=5).get("data") or [] if a.get("id") and name_key(a.get("name", "")) == key]
    return max(same, key=lambda a: a.get("nb_fan") or 0)["id"] if same else None


def centre_ids(app: App, centre: dict[str, float], taste: Taste, g: Graph | None = None) -> dict[str, tuple[int, str]]:
    """The centre's heaviest artists that Deezer knows: key -> (id, name). With `g` those not looked up yet are asked for: who is
    only a guest in the library (bbno$ with GONE.Fludd) was never looked up, and the wave by them was filled around the host."""
    from . import feats as F
    from . import graph as G

    known, feats = G.load(app)["artists"], F.load(app)
    out = {}
    for a in sorted(centre, key=lambda x: -centre[x])[:CENTRE_ARTISTS]:
        aid = (known.get(a) or {}).get("id") or (feats.get(a) or {}).get("id")
        if aid or g and (aid := find_artist(g, a, taste.display.get(a) or a)):
            out[a] = (aid, taste.display.get(a) or a)
    return out


def titles_lang(key: str, rec: dict) -> dict[str, float] | None:
    from . import lang

    return lang.by_titles([t.get("title") or "" for t in rec.get("tracks") or [] if name_key((t.get("artist") or {}).get("name", "")) == key])


def centre_candidates(app: App, centre: dict[str, float], graph: Graph | None = None, taste: Taste | None = None,
                      limit: int = 60, seeded: bool = False, without: set[str] = frozenset()) -> list[dict]:
    """`seeded`, a wave «by» somebody: also the partners of the partners (a small scene is soon over), and as many different
    artists as there are first. New tracks around the current «Поток» centre: unheard tracks of its artists, of those they record with, of the related
    artists that hold (recs/feats.py), their Deezer radio. The way each one was found is kept as a graph edge (recs/graph.py), so the
    new artist is «next to» the centre artist straight away."""
    from . import feats as F
    from . import graph as G
    from . import lang

    if not centre:
        return []
    feats = F.load(app)
    g = graph or Graph(app)
    if taste is None:
        with app.db.session() as s:
            taste = load_taste(s, app.user_id)
    d = G.load(app)
    isrcs, dz, titles = _in_library_index(taste)
    score: dict[int, float] = defaultdict(float)
    info: dict[int, dict] = {}
    edges: list[tuple[str, str, float]] = []

    def add(tr: dict, w: float) -> None:
        if not tr.get("id") or not tr.get("readable", True) or not _is_original(tr):
            return
        a = name_key((tr.get("artist") or {}).get("name", ""))
        if (tr.get("isrc") or "").upper() in isrcs or tr["id"] in dz or (_title_key(tr.get("title", "")), a) in titles:
            return
        if a in without or taste.artist_score(a) < -0.3 or taste.tired_of(a):
            return
        score[tr["id"]] = max(score[tr["id"]], w)
        info.setdefault(tr["id"], tr)

    for a, w in sorted(centre.items(), key=lambda x: -x[1])[:CENTRE_ARTISTS]:
        rec = feats.get(a) or {}
        aid = (d["artists"].get(a) or {}).get("id") or rec.get("id")
        if not aid:
            continue
        sings = titles_lang(a, rec)
        # small artists have no «top» in Deezer: their newest releases (2026-12-23, Clonnex: 65 releases, top 0)
        for tr in [*g.top(aid, 8), *rec.get("tracks", [])][:60 if seeded else 12]:
            add(tr, w)
        for i, (pk, (n, pid, _name)) in enumerate(F.best_partners(rec)):  # who they record with
            theirs = (feats.get(pk) or {}).get("tracks") or g.top(pid, 3)
            other = seeded and lang.foreign(sings, titles_lang(pk, feats.get(pk) or {}))  # rare in the wave (recs/circle.py)
            for tr in theirs[:1 if other else 3]:
                add(tr, w * (0.3 if other else 0.9 - 0.02 * i + 0.02 * min(n, 3)))
            if other:
                continue
            for _k, (_n, pid2, _nm) in F.best_partners(feats.get(pk) or {}, 3) if seeded else ():
                for tr in g.top(pid2, 2):
                    add(tr, 0.35 * w)
        kin = {k: (rid, kw) for k, rid, kw, _g in rec.get("kin") or []}
        if "kin" not in rec:  # not checked yet: Deezer's word, as a hint
            kin = {name_key(r.get("name", "")): (r["id"], 0.4) for r in g.related(aid, 6)}
        for rk, (rid, kw) in sorted(kin.items(), key=lambda x: -x[1][1])[:6]:
            if kw < 0.25:
                continue  # listed one way and of another genre
            edges.append((a, rk, 0.9))
            for tr in g.top(rid, 2):
                add(tr, w * kw)
        for tr in g.radio(aid)[:12]:  # made of the same «related»: only where those hold
            rk = name_key((tr.get("artist") or {}).get("name", ""))
            if rk != a and kin.get(rk, (0, 0.0))[1] < 0.25 and rk not in (rec.get("with") or {}):
                continue
            add(tr, 0.7 * w)
    G.add_edges(app, edges)
    out, per_artist = [], Counter()
    for tid in sorted(score, key=lambda t: -score[t]):
        tr = info[tid]
        a = (tr.get("artist") or {}).get("name", "")
        if per_artist[name_key(a)] >= ((8 if seeded else 4) if name_key(a) in centre else 2):
            continue
        per_artist[name_key(a)] += 1
        out.append({"deezer_id": tid, "title": tr.get("title", ""), "artist": a,
                    "album": (tr.get("album") or {}).get("title"), "duration_ms": (tr.get("duration") or 0) * 1000,
                    "isrc": tr.get("isrc"), "explicit": tr.get("explicit_lyrics"), "preview": tr.get("preview")})
        if len(out) >= limit:
            break
    if seeded:
        # what is missing first: whose songs are here already (the artist's own, mostly) waits for one of each partner
        here = Counter(t.artists[0] for t in taste.tracks.values() if t.artists)
        nth: Counter = Counter({a: 2 for a in centre if here[a] >= 3})
        turn = []
        for c in out:
            k = name_key(c["artist"])
            turn.append(nth[k] // (2 if k in centre else 1) + (9 if version_penalty(c["title"]) else 0))  # versions last
            nth[k] += 1
        out = [c for _, c in sorted(zip(turn, out, strict=True), key=lambda x: x[0])]
    return out


def fill_buffer(app: App, per_tick: int = 10, graph: Graph | None = None, centre: dict[str, float] | None = None,
                only: str | None = None, skip_skits: bool = False, urgent: bool = False, seeded: bool = False,
                without: set[str] = frozenset()) -> int:
    """`urgent`: the wave by `only` waits for its first track: three of theirs go before the rest of the buffer.
    Top up the «Поток» cache within its limits (recs/cache.py): around the current centre of the wave when
    there is one (2026-12-04: the cache used to be filled from the overall top, unrelated to what plays),
    otherwise from the overall candidates."""
    from ..ingest.canon import Canon
    from ..ingest.pipeline import new_item
    from . import cache

    circle_pool = centre_candidates(app, centre, graph, seeded=True, without=without) if seeded and centre and not only else []
    if circle_pool:
        _drop_waiting(app, {str(c["deezer_id"]) for c in circle_pool})
    with app.db.session() as s:
        flow_items = list(s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id,
                                                             IngestItem.origin == "flow")))
    inflight = sum(1 for it in flow_items if it.status in ("queued", "resolving", "searching", "downloading"))
    tried = {str((it.canon_json or {}).get("deezer_id")) for it in flow_items}
    need = min(per_tick, cache.room(app) - inflight)
    if urgent:
        wanted = sum(1 for it in flow_items if it.asked_at and it.status in ("queued", "resolving", "searching", "downloading"))
        need = 3 - wanted
    if need <= 0:
        return 0
    if only == "@new":  # «Волна по новинкам»: tracks of the new releases
        from .newwave import candidates as new_candidates

        pool = new_candidates(app)
    elif only:  # «Только он»: the artist's own tracks and features, nothing around
        pool = only_candidates(app, only, graph)
    else:
        pool = circle_pool or (centre_candidates(app, centre, graph) if centre and not seeded else [])
    if not pool and not only and not seeded:  # a wave «by» something is not topped up with what is good in general
        pool = candidates(app, graph=graph)
    queued = 0
    for c in pool:
        if str(c["deezer_id"]) in tried or (skip_skits and is_skit(c["title"], c.get("duration_ms"))):
            continue  # a skit the wave would leave out anyway
        canon = Canon(title=c["title"], artists=[c["artist"]], duration_ms=c["duration_ms"], isrc=c.get("isrc"),
                      explicit=c.get("explicit"), album=c.get("album"), deezer_id=str(c["deezer_id"]),
                      preview=c.get("preview"), source="deezer")
        new_item(app, canon.query_text, origin="flow", canon=canon, asked_at=now_ms() if urgent else None)
        tried.add(str(c["deezer_id"]))
        queued += 1
        if queued >= need:
            break
    return queued


def _drop_waiting(app: App, fits: set[str]) -> int:
    """Finds are fetched one by one, 20–60 s each: those another wave has queued and nobody has begun would come before the first
    one of this wave. They are not remembered as tried: a wave they fit will queue them again."""
    with app.db.session() as s:
        gone = [it for it in s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.origin == "flow",
                                                                IngestItem.status == "queued", IngestItem.asked_at == 0,
                                                                IngestItem.staged_path.is_(None)))
                if str((it.canon_json or {}).get("deezer_id")) not in fits]
        for it in gone:
            s.delete(it)
        return len(gone)


def prune_offtopic(app: App, centre: dict[str, float], keep: set[str], limit: int = 4, seeded: bool = False, misfit: set[str] = frozenset()) -> int:
    """The wave has moved on: drop unheard cached finds that are far from the centre (not even two steps
    away), so the cache has room for ones that fit. Only when the cache is full. `seeded`, a wave «by» an artist / album /
    track: everything not close to it goes, the furthest first (2026-12-23: 20 finds of the plain wave held the cache, and the
    wave by Clonnex got nothing new)."""
    from . import cache
    from . import graph as G

    if not centre:
        return 0
    with app.db.session() as s:
        taste = load_taste(s, app.user_id)
        rows = [r for r in cache._rows(s, app.user_id) if r[3] is None and r[0] not in keep]
    sim = G.build(app, taste, scene=seeded)
    views = _artist_views(taste, sim, Centre(centre, {}, set()))
    far = []
    for tid, *_ in rows:
        t = taste.tracks.get(tid)
        v = views.get(t.artists[0]) if t and t.artists else None
        if tid in misfit:
            far.append((-1.0, tid))
        elif v is not None and (v.rel < 0.1 if seeded else v.rel < 0.05 and v.hop2 < 0.05):
            far.append((v.rel + (0.1 * v.fit if seeded else v.hop2), tid))
    far.sort()
    for _, tid in far[:limit]:
        cache.evict(app, tid)
    return min(limit, len(far))


def prune_not_only(app: App, only: str, keep: set[str], limit: int = 4) -> int:
    """A strict wave («Только X», «Волна по новинкам») takes new tracks only of its own: a full cache of other
    unheard finds left it nothing (2026-12-05, room 0 → the wave never started). They make room."""
    from . import cache

    if only == "@new":
        from .newwave import release_tracks

        fits = set(release_tracks(app))
    with app.db.session() as s:
        taste = load_taste(s, app.user_id)
        rows = [r for r in cache._rows(s, app.user_id) if r[3] is None and r[0] not in keep]
    drop = []
    for tid, *_ in rows:
        t = taste.tracks.get(tid)
        if t is None:
            continue
        ok = (t.deezer_id in fits) if only == "@new" else (only in t.artists)
        if not ok:
            drop.append(tid)
    for tid in drop[:limit]:
        cache.evict(app, tid)
    return min(limit, len(drop))


# ---------------------------------------------------------------- radio and «Поток»

# ---------------------------------------------------------------- «Поток» (rework 2026-12-04)
#
# A dynamic playlist. The session has a «centre»: a weighted set of artists built from how the user reacts
# (finish +, replay ++, like +++, early skip −, scrub / skip after 30 s −), older reactions fading with a
# half-life of ~10 tracks — the centre drifts, it does not stick to one artist. Every next track is one of:
#   core 60 %     — close to the centre (graph similarity, recs/graph.py);
#   side 30 %     — a neighbour of the centre that is not the centre itself, any direction;
#   explore 10 %  — two steps away: a chance to turn somewhere else, but never an unrelated jump.
# The «Знакомое / Новое» slider is orthogonal: for each pick, library or the new-track cache (only when a
# fitting new one is there; otherwise a familiar one takes its place). Hard caps: an artist at most 2 in any
# 10 in a row, never twice in a row; an album once in 5. A wave «by» somebody: recs/circle.py. Each pick
# also has to follow the previous one well (similarity, genre family, title language).

FLOW_EVENTS = {"finish": 1.0, "replay": 2.0, "like": 2.5, "played": -0.3, "scrub": -0.5, "skip": -1.5,
               "dislike": -3.0}
HALF_LIFE_TRACKS = 10
REFUSED = 2  # early skips of the wave's own artist, nothing of theirs played through between: they leave, the wave stays
SLOTS = (("core", 0.6), ("side", 0.3), ("explore", 0.1))
CAP_WINDOW, CAP, ALBUM_WINDOW = 10, 2, 5
# The plain wave goes in different directions (owner 2026-12-24: CUPSIZE, 17 SEVENTEEN and their song together in a row of picks,
# then two of GONE.Fludd): the artists of the first tracks made the centre, and it pulled in their neighbours. While the library
# has enough: an artist (a guest too) once in REST tracks, at most CORNER of ten from one circle of friends, and one track of a
# portion from a corner that has not been heard lately.
REST, CORNER, CORNER_SIM = 8, 3, 0.4
PORTION = 5


@dataclass
class FlowSession:
    novelty: float = 0.3  # 0 = only familiar, 1 = only new (cache)
    only_liked: bool = False  # removed 2026-12-04 (that is «Любимые треки», not a wave); ignored
    exclude: list[str] = field(default_factory=list)  # already played / queued in this session
    feedback: list[dict] = field(default_factory=list)  # in order: {track_id, event: FLOW_EVENTS key}
    seed: dict | None = None  # wave "by": {"kind": "artist", "name"} | {"kind": "album"|"track", "id"}
    recent: list[str] = field(default_factory=list)  # the queue's tail before this portion, in play order
    centre: dict[str, float] = field(default_factory=dict)  # out: the centre this portion was built around
    must: bool = True  # nothing is left to play: something rather than nothing. Else a wave «by» somebody waits for its own finds
    held: bool = False  # the slider was moved by hand in this wave: its share is kept to
    share: float | None = None  # out: the share of finds a wave «by» somebody needs (recs/circle.py); None: the slider's
    instead: set[str] = field(default_factory=set)  # out: nothing of the wave's artist is to be found, it is by these they sang with
    bare: bool = False  # out: the wave's artist is only a guest on somebody's song here
    misfit: set[str] = field(default_factory=set)  # out: cached finds of another mood than this wave: they only take the room
    waiting: bool = False  # out: a wave «by» somebody has given what fits, the rest is being fetched
    gone: set[str] = field(default_factory=set)  # out: of the wave's own artists, those skipped out of it: no new songs of theirs
    skip_skits: bool = False  # leave out skits / intros (Настройки → «Без скитов и интро»)


# owner 2026-12-18: length alone cut real songs (WENARO «27mix» runs 50–90 s a track), a word alone too (Lxner
# «рядом (Outro)», drowsyy «outro» are full songs): a skit has the word AND is under 1.5 min. Same in player/short.ts
SKIT = re.compile(r"(?<!\w)(скит|скиты|skit|интро|intro|оутро|аутро|outro|интерлюдия|интерлюдии|interlude|вступление)(?!\w)",
                  re.I)
SKIT_MAX_MS = 90_000


def is_skit(title: str, duration_ms: int | None) -> bool:
    return bool(duration_ms and 0 < duration_ms < SKIT_MAX_MS and SKIT.search(title or ""))


def short(t: TrackRow, sess: FlowSession) -> bool:
    return sess.skip_skits and is_skit(t.title, t.duration_ms)


@dataclass
class Centre:
    pos: dict[str, float]  # artist -> share of the positive mass (sums to 1)
    neg: dict[str, float]  # artist -> how much it is pushed away
    own: set[str]  # the wave's seed artists
    genre: dict[str, float] = field(default_factory=dict)  # genre family -> session pull (+ liked … − skipped)
    gone: set[str] = field(default_factory=set)  # of `own`: refused by the user, the wave is not about them any more


def joint_songs(taste: Taste, key: str) -> list[TrackRow]:
    """Somebody who is here only as a guest: the songs with them. Empty also when they have one of their own."""
    if any(t.artists and t.artists[0] == key and not t.preview for t in taste.tracks.values()):
        return []
    return [t for t in taste.tracks.values() if key in t.artists[1:] and not t.preview]


def stand_ins(app: App, taste: Taste, key: str, g: Graph | None = None) -> set[str]:
    """Deezer's page of a guest may be a namesake's, with the one joint song glued to it (BossBoy with Clonnex, 2026-12-24: the page has
    «Hilton», «Gospel Crush» and five fans). Its songs are in another language than the joint one, and Deezer relates it to nobody —
    bbno$, a real guest of another language, has relatives. Then the wave is about those they were heard with; empty: the page is theirs.
    `g`: look now, before the page has been read whole (recs/feats.py)."""
    from . import feats, lang

    if not (joint := joint_songs(taste, key)):
        return set()
    rec = feats.load(app).get(key) or {}
    if "kin" not in rec:
        name = taste.display.get(key) or key
        if not g or not (aid := rec.get("id") or find_artist(g, key, name)):
            return set()
        # a page of five listeners has no «top»: then the names of its releases, without the joint one
        known = {_title_key(t.title) for t in joint}
        tracks = rec.get("tracks") or g.top(aid, 30) or [{"title": r["title"], "artist": {"name": name}} for r in g.releases(aid) or []
                                                         if r.get("title") and _title_key(r["title"]) not in known]
        rec = {**rec, "id": aid, "name": name, "tracks": tracks, "kin": g.related(aid, 3)}
        if not rec["kin"]:  # known from now on, also to the wave itself
            feats._save(app, {key: {"at": 0, "n": 0, "with": {}, "genre": None, **rec}})
    if rec["kin"]:
        return set()
    langs = lang.by_track(app, {t.id: t for t in joint})
    page = titles_lang(key, {"tracks": [t for t in rec["tracks"] if name_key((t.get("artist") or {}).get("name", "")) == key]})
    if not lang.foreign(page, dict(Counter(langs.values()))):
        return set()
    return {a for t in joint for a in t.artists[:3] if a != key}


def seed_own(app: App, taste: Taste, seed: dict | None) -> set[str]:
    """The artists of a wave by artist / album / track."""
    if not seed:
        return set()
    own: set[str] = set()
    if seed.get("kind") == "artist":
        key = name_key(seed.get("name", ""))
        own |= (set() if seed.get("only") else stand_ins(app, taste, key)) or {key}
    elif seed.get("kind") == "track" and seed.get("id") in taste.tracks:
        own |= set(taste.tracks[seed["id"]].artists[:2])
    elif seed.get("kind") == "album":
        with app.db.session() as s:
            for arts in s.scalars(select(Track.artists_json).where(Track.album_id == seed.get("id"),
                                                                    Track.deleted.is_(False))):
                own |= {k for k in map(name_key, (arts or [])[:2]) if k}
    return {a for a in own if a}


def flow_centre(taste: Taste, sess: FlowSession, own: set[str], sim=None) -> Centre:
    c: dict[str, float] = defaultdict(float)
    gen: dict[str, float] = defaultdict(float)  # skipping five rap artists in a row is about rap, not about them
    for a in own:
        c[a] += 3.0
    k = 0.5 ** (1 / HALF_LIFE_TRACKS)
    heard = set()
    no: Counter = Counter()  # early skips of a seed artist since something of theirs was played through
    for f in sess.feedback:
        t = taste.tracks.get(f.get("track_id"))
        w = FLOW_EVENTS.get(f.get("event"))
        if not t or not t.artists or w is None:
            continue
        heard.add(t.id)
        for a in own & {t.artists[0]}:  # a guest verse on somebody's song is neither for nor against
            no[a] = 0 if w > 0 else no[a] + {"skip": 1, "dislike": REFUSED}.get(f["event"], 0)
        for a in c:
            c[a] *= k
        for g in gen:
            gen[g] *= k
        c[t.artists[0]] += w
        if sim is not None and (g := sim.genre.get(t.artists[0])):
            gen[g] += w
        for b in t.artists[1:2]:
            c[b] += 0.5 * w
    # queued / playing but not judged yet: the portion goes on from there
    for tid in sess.recent[-3:]:
        t = taste.tracks.get(tid)
        if t and t.artists and tid not in heard:
            c[t.artists[0]] += 0.3
    gone = {a for a in own if no[a] >= REFUSED}
    for a in gone:  # what is left of the start must not bring them back
        c[a] = min(c[a], -0.5)
    if own and c:  # a wave «by» X stays about X unless X itself is being skipped
        top = max(c.values())
        for a in own - gone:
            if c[a] >= 0:
                c[a] = max(c[a], 0.5 * top)
    pos = {a: v for a, v in c.items() if v > 0}
    tot = sum(pos.values())
    return Centre({a: v / tot for a, v in pos.items()} if tot else {}, {a: -v for a, v in c.items() if v < 0}, own,
                  dict(gen), gone)


@dataclass
class _ArtistView:
    rel: float  # similarity to the centre
    avoid: float
    fit: float  # genre / language fit to the centre
    hop2: float  # reachable in two steps


def _artist_views(taste: Taste, sim, cen: Centre) -> dict[str, _ArtistView]:
    arts = {t.artists[0] for t in taste.tracks.values() if t.artists}

    def rel(b: str) -> float:
        return min(1.0, sum(w * sim.sim(a, b) for a, w in cen.pos.items()))

    rels = {b: rel(b) for b in arts | set(cen.pos)}
    out = {}
    for b in arts:
        avoid = sum(v * (1.0 if a == b else 0.5 * sim.sim(a, b)) for a, v in cen.neg.items())
        fit = sum(w * sim.fit(a, b) for a, w in cen.pos.items()) if cen.pos else 1.0
        hop2 = max((rels.get(c, rel(c)) * w for c, w in sim.neighbours(b).items()), default=0.0)
        out[b] = _ArtistView(rels[b], avoid, fit, hop2)
    return out


def _slot_score(slot: str, v: _ArtistView, share: float) -> float | None:
    """None: the artist is not a fit for this slot."""
    if slot == "core":
        return None if v.rel < 0.15 else 3.0 * v.rel + 1.5 * (v.fit - 1)
    if slot == "side":
        if share > 0.08 or v.rel < 0.06 or v.rel > 0.6:
            return None
        return 1.5 * min(v.rel, 0.45) + 2.0 * (v.fit - 1)
    if slot == "explore":
        if share > 0 or v.rel >= 0.15 or v.hop2 < 0.05:
            return None
        return 2.0 * v.hop2 + 1.5 * (v.fit - 1)
    if slot == "any":  # nothing related is left under the caps: at least no genre / language jump
        return None if v.fit < 0.7 else 0.5 * v.rel
    return 0.5 * v.rel + 1.5 * (v.fit - 1)  # "last": the very last resort


# sounds like the track before / like the track the wave is «by»; the artist is skipped lately. `hearth eval flow`
W_NEXT, W_SEED, W_SKIPS = 0.8, 0.5, 0.8


class Scorer:
    """How well a track goes on from the session: the artist (graph), the taste, the sound. One for flow_batch and for the
    check on the history (recs/evaluate.py)."""

    def __init__(self, app: App, taste: Taste, sess: FlowSession, now: int, sound=None, sim=None):
        from . import graph as G
        from .sound import Sound

        self.taste, self.now = taste, now
        self.sim = sim or G.build(app, taste)
        self.own = seed_own(app, taste, sess.seed)
        self.cen = flow_centre(taste, sess, self.own, self.sim)
        self.views = _artist_views(taste, self.sim, self.cen)
        self.sound = sound or Sound(app, taste.tracks)
        self.seed_track = sess.seed.get("id") if sess.seed and sess.seed.get("kind") == "track" else None

    def base(self, t: TrackRow) -> float:
        a, taste = t.artists[0], self.taste
        return (0.35 * taste.artist_score(a) + 0.3 * math.tanh(taste.track_aff.get(t.id, 0)) + 0.3 * (t.liked > 0)
                - recency_penalty(taste.last_played.get(t.id), self.now) / 3 - W_SKIPS * taste.skip_share(a)
                - version_penalty(t.title) - taste.again(t.id))

    def view(self, t: TrackRow) -> _ArtistView:
        return self.views.get(t.artists[0]) or _ArtistView(0.0, 0.0, 1.0, 0.0)

    def after(self, t: TrackRow, prev: TrackRow | None) -> float:
        """The session's pull and the step from the track before."""
        b, sim = t.artists[0], self.sim
        out = 1.2 * math.tanh(self.cen.genre.get(sim.genre.get(b) or "", 0.0) / 3) - 1.5 * self.view(t).avoid
        out += W_SEED * self.sound.pair(self.seed_track, t.id)
        if prev is not None and prev.artists:
            p = prev.artists[0]
            out += 0.8 * sim.sim(p, b) + 1.5 * (sim.fit(p, b) - 1) + W_NEXT * self.sound.pair(prev.id, t.id)
        return out


def flow_batch(app: App, sess: FlowSession, n: int = 5, seed: int | None = None, graph: Graph | None = None) -> list[str]:
    """Next portion of «Поток» (see the comment above). `graph` is unused (kept for callers / tests): the
    similarity comes from recs/graph.py, the Deezer part of which is fetched in the background."""
    from .cache import offers, played_ids

    now = now_ms()
    with app.db.session() as s:
        taste = load_taste(s, app.user_id, now)
        excl = set(sess.exclude) | played_ids(s)  # a heard find is not offered again
        # beyond the one offered least: when every find has been offered a few times, they are even again
        n_of = offers(s)
        least = min((n_of.get(t.id, 0) for t in taste.tracks.values() if t.preview and t.id not in excl), default=0)
        taste.offers = {i: k - least for i, k in n_of.items() if k > least}
    excl |= {t.id for t in taste.tracks.values() if short(t, sess)}
    if sess.seed and sess.seed.get("kind") == "artist" and sess.seed.get("only"):
        return _only_batch(taste, sess, excl, n, now, random.Random(seed))
    if sess.seed and sess.seed.get("kind") == "new":  # «Волна по новинкам»
        from . import newwave

        return newwave.batch(app, taste, sess, excl, n, random.Random(seed))
    sc = Scorer(app, taste, sess, now)
    sim, own, cen = sc.sim, sc.own, sc.cen
    sess.centre = dict(cen.pos)
    rng = random.Random(seed)
    if own:  # a wave «by» somebody has rules of its own, to its end
        from . import circle

        return circle.batch(app, taste, sess, sc, excl, n, rng)

    fam, new = _pools(taste, sess, excl, n)
    if sess.seed and sess.seed.get("kind") == "mood":
        fam, new = _mood_pools(app, taste, sess, fam, new, n)
    bases = {t.id: sc.base(t) for t in fam + new}

    # what came before this portion, for the caps and the first transition
    seq_arts: list[list[str]] = []
    seq_all: list[list[str]] = []  # with every guest
    seq_albums: list[str | None] = []
    songs: set[tuple] = set()
    prev: TrackRow | None = None
    for tid in sess.recent[-CAP_WINDOW:]:
        t = taste.tracks.get(tid)
        if t:
            prev = t
            seq_arts.append(t.artists[:2])
            seq_all.append(t.artists)
            seq_albums.append(t.album_id)
            songs.add(song_key(t.title, (t.artists or [""])[0]))

    spread = sess.seed is None
    scene = sim
    if spread:  # «played one after another» ties nearly everybody the user plays: the circles are by songs together and «related»
        from . import graph as G

        scene = G.build(app, taste, scene=True)

    def corner(a: str) -> int:
        """How many of the last tracks are by this artist's circle."""
        return sum(any(a == x or scene.sim(a, x) >= CORNER_SIM for x in w) for w in seq_arts[-(CAP_WINDOW - 1):])

    def allowed(t: TrackRow) -> bool:
        arts = t.artists[:2]
        if spread and (any(a in w for w in seq_all[-REST:] for a in t.artists) or corner(t.artists[0]) >= CORNER):
            return False
        if seq_arts and set(arts) & set(seq_arts[-1]):
            return False
        window = seq_arts[-(CAP_WINDOW - 1):]
        for a in arts:
            if sum(a in w for w in window) >= CAP:
                return False
        if t.album_id and t.album_id in seq_albums[-(ALBUM_WINDOW - 1):]:
            return False
        return song_key(t.title, t.artists[0]) not in songs

    def choose(pool: list[TrackRow], slot: str) -> TrackRow | None:
        scored = []
        for t in pool:
            v = sc.view(t)
            if slot == "turn":  # somewhere else, never a genre / language jump: loved, and it goes with the track before
                far = corner(t.artists[0]) == 0 and v.rel < 0.15 and v.fit >= 0.7 and cen.genre.get(sim.genre.get(t.artists[0]) or "", 0.0) > -2.0
                ss = 1.0 * taste.artist_score(t.artists[0]) if far else None
            else:
                ss = _slot_score(slot, v, cen.pos.get(t.artists[0], 0.0))
            if ss is None or (v.avoid >= 1.0 and slot != "last") or not allowed(t):
                continue
            scored.append((ss + bases[t.id] + sc.after(t, prev), t))
        if not scored:
            return None
        scored.sort(key=lambda x: -x[0])
        top = scored[:30]
        mx = top[0][0]
        return rng.choices([t for _, t in top], [math.exp((x - mx) / 0.6) for x, _ in top])[0]

    out: list[str] = []
    if not cen.pos:
        fam_, new_ = _other_kind(sim, cen, sess, fam, new)
        out = _start(taste, sim, cen, fam_, new_, sess.novelty, bases, allowed, n, rng)
        fam, new = [t for t in fam if t.id not in out], [t for t in new if t.id not in out]
        for tid in out:
            prev = t = taste.tracks[tid]
            seq_arts.append(t.artists[:2])
            seq_all.append(t.artists)
            seq_albums.append(t.album_id)
            songs.add(song_key(t.title, t.artists[0]))
    left = n - len(out)
    turn = rng.randrange(max(left, PORTION)) if spread and cen.pos else -1
    for i in range(left):
        r = rng.random()
        slot = "core" if r < SLOTS[0][1] else "side" if r < SLOTS[0][1] + SLOTS[1][1] else "explore"
        order = {"core": ["core", "side", "explore", "any", "last"], "side": ["side", "core", "explore", "any", "last"],
                 "explore": ["explore", "side", "core", "any", "last"]}[slot]
        want_new = new and rng.random() < sess.novelty
        pick = (want_new and choose(new, "turn") or choose(fam, "turn")) if i == turn else None
        if want_new and pick is None:
            # one that fits, in this slot or another: the slider says how much is new (2026-12-08: at «100 % новое» a
            # third was, only the slot drawn was tried). Never a jump: then a familiar one takes its place
            pick = next((p for sl in order[:-1] if (p := choose(new, sl))), None)
            if pick is None and spread:  # the slider before the spread: at the common caps
                spread = False
                pick = next((p for sl in order[:-1] if (p := choose(new, sl))), None)
                spread = True
        for sl in order:
            if pick:
                break
            if sl != "last" or not out:  # a shorter portion beats a jump; the next one starts from a moved centre
                pick = choose(fam, sl)
        if pick is None and new:
            pick = choose(new, "any") or (None if out else choose(new, "last"))
        if pick is None and spread:  # a small library: the common caps are enough
            spread = False
            pick = next((p for sl in order if (sl != "last" or not out) and (p := choose(fam, sl))), None) or (choose(new, "any") if new else None)
            spread = True
        if pick is None:
            break
        out.append(pick.id)
        prev = pick
        seq_arts.append(pick.artists[:2])
        seq_all.append(pick.artists)
        seq_albums.append(pick.album_id)
        songs.add(song_key(pick.title, pick.artists[0]))
        if pick in fam:
            fam.remove(pick)
        else:
            new.remove(pick)
    if not out and fam and sess.seed and sess.seed.get("kind") == "mood":
        out = [t.id for t in rng.sample(fam, min(n, len(fam)))]  # a handful of tracks: repeats beat silence
    return out


def needs_tracks(seed: dict | None, ids: list[str]) -> str | None:
    """The wave by an artist has nothing of theirs to start with: the cache is filled with their tracks first."""
    return name_key(seed.get("name", "")) or None if not ids and seed and seed.get("kind") == "artist" else None


ONLY_FAMILIAR = 0.001  # the slider at «100 % знакомое»


def _pools(taste: Taste, sess: FlowSession, excl: set[str], n: int, key: str | None = None) -> tuple[list, list]:
    """(familiar = library, new = cached finds). At «100 % знакомое» nothing new at all (owner 2026-12-05: a friend
    with a small library got new tracks — the familiar ones ran out and the portion was topped up with new);
    instead, when the library has too few unheard tracks left, heard ones come back (not the last 15)."""
    def ok(t: TrackRow) -> bool:
        return bool(t.artists) and t.liked >= 0 and (key is None or key in t.artists) and not short(t, sess)

    fam = [t for t in taste.tracks.values() if ok(t) and not t.preview and t.id not in excl]
    new = [t for t in taste.tracks.values() if ok(t) and t.preview and t.id not in excl]
    if sess.novelty < ONLY_FAMILIAR:
        new = []
        if len(fam) < 3 * n:
            recent = set(sess.recent[-15:])
            have = {t.id for t in fam}
            fam += [t for t in taste.tracks.values() if ok(t) and not t.preview and t.id not in have and t.id not in recent]
    return fam, new


def _mood_pools(app: App, taste: Taste, sess: FlowSession, fam: list, new: list, n: int) -> tuple[list, list]:
    """«Спокойное» / «Энергичное»: only the tracks of that side. A third of a small library is soon heard: then
    heard ones come back, the most recent half of them excepted."""
    from . import mood

    mood.prepare(app)
    fit = mood.fitting(app, sess.seed.get("mood", "calm"))
    fam, new = [t for t in fam if t.id in fit], [t for t in new if t.id in fit]
    if len(fam) < 2 * n:
        side = [t for t in taste.tracks.values()
                if t.id in fit and t.artists and not t.preview and t.liked >= 0 and not short(t, sess)]
        recent = set(sess.recent[-min(15, len(side) // 2):]) if len(side) > 1 else set()
        have = {t.id for t in fam}
        fam += [t for t in side if t.id not in have and t.id not in recent]
    return fam, new


def only_key(seed: dict | None) -> str | None:
    """«Только он»: the artist of a strict wave (name key); «Волна по новинкам»: newwave.NEW; else None."""
    if seed and seed.get("kind") == "new":
        from .newwave import NEW

        return NEW
    if seed and seed.get("kind") == "artist" and seed.get("only"):
        return name_key(seed.get("name", "")) or None
    return None


def _only_batch(taste: Taste, sess: FlowSession, excl: set[str], n: int, now: int, rng: random.Random) -> list[str]:
    """«Только он» (owner 2026-12-05): every track the artist is credited on — solo and features, from the library
    and new ones from the cache (filled with the artist's Deezer tracks, fill_buffer(only=…)). No other artists,
    no song twice, not the same album twice in a row; the novelty slider decides familiar vs new."""
    key = only_key(sess.seed)
    songs = {song_key(t.title, t.artists[0]) for tid in sess.recent[-50:] if (t := taste.tracks.get(tid))}
    last_album = next((t.album_id for tid in reversed(sess.recent) if (t := taste.tracks.get(tid))), None)
    fam, new = _pools(taste, sess, excl, n, key)
    if not fam and not new:  # «100 % знакомое», but the library has nothing of theirs: they were asked for by name
        fam, new = _pools(taste, replace(sess, novelty=1.0), excl, n, key)

    def weight(t: TrackRow) -> float:
        return (0.6 * math.tanh(taste.track_aff.get(t.id, 0)) + 0.4 * (t.liked > 0)
                - recency_penalty(taste.last_played.get(t.id), now) / 2 - version_penalty(t.title)
                - taste.again(t.id) - 0.2 * (t.artists[0] != key))  # features a little less often than their own songs

    out: list[str] = []
    for _ in range(n):
        pool = new if new and (rng.random() < max(sess.novelty, 0.25) or not fam) else fam
        ok = [t for t in pool if song_key(t.title, t.artists[0]) not in songs and (t.album_id is None or t.album_id != last_album)]
        ok = ok or [t for t in pool if song_key(t.title, t.artists[0]) not in songs]
        if not ok:
            other = fam if pool is new else new
            ok = [t for t in other if song_key(t.title, t.artists[0]) not in songs]
        if not ok:
            break
        ok.sort(key=weight, reverse=True)
        top = ok[:25]
        mx = weight(top[0])
        pick = rng.choices(top, [math.exp((weight(t) - mx) / 0.5) for t in top])[0]
        out.append(pick.id)
        songs.add(song_key(pick.title, pick.artists[0]))
        last_album = pick.album_id
        (fam if pick in fam else new).remove(pick)
    sess.centre = {key: 1.0} if key else {}
    return out


def only_candidates(app: App, key: str, graph: Graph | None = None, taste: Taste | None = None,
                    limit: int = 40) -> list[dict]:
    """New tracks for «Только он»: the artist's Deezer top (their features included) and a search by name —
    only tracks that credit them, not in the library."""
    from . import graph as G

    g = graph or Graph(app)
    if taste is None:
        with app.db.session() as s:
            taste = load_taste(s, app.user_id)
    aid = (G.load(app)["artists"].get(key) or {}).get("id")
    name = taste.display.get(key) or key
    if not aid:
        aid = find_artist(g, key, name)
    isrcs, dz, titles = _in_library_index(taste)
    found: list[dict] = []
    if aid:
        found += g.get(f"/artist/{aid}/top", limit=100).get("data") or []
    found += g.get("/search", q=f'artist:"{name}"', limit=50).get("data") or []
    found += g.get("/search", q=name, limit=50).get("data") or []
    out, seen, songs = [], set(), set()
    for tr in found:
        if not tr.get("id") or tr["id"] in seen or not tr.get("readable", True) or not _is_original(tr):
            continue
        seen.add(tr["id"])
        credits = [c.get("name", "") for c in tr.get("contributors") or []] + [(tr.get("artist") or {}).get("name", "")]
        if key not in {name_key(c) for c in credits} and not re.search(rf"\b{re.escape(name)}\b", tr.get("title", ""), re.I):
            continue
        a = (tr.get("artist") or {}).get("name", "")
        sk = song_key(tr.get("title", ""), name_key(a))
        if (tr.get("isrc") or "").upper() in isrcs or tr["id"] in dz or (_title_key(tr.get("title", "")), name_key(a)) in titles \
                or sk in songs:
            continue
        songs.add(sk)
        out.append({"deezer_id": tr["id"], "title": tr.get("title", ""), "artist": a,
                    "album": (tr.get("album") or {}).get("title"), "duration_ms": (tr.get("duration") or 0) * 1000,
                    "isrc": tr.get("isrc"), "explicit": tr.get("explicit_lyrics"), "preview": tr.get("preview")})
        if len(out) >= limit:
            break
    return out


def _other_kind(sim, cen: Centre, sess: FlowSession, fam: list, new: list) -> tuple[list, list]:
    """Everybody so far was skipped in a wave that is by nobody: away from them, from those near them and from their genres."""
    if not sess.feedback:
        return fam, new

    def ok(t: TrackRow) -> bool:
        a = t.artists[0]
        if a in cen.neg or any(sim.sim(a, x) >= 0.25 for x in cen.neg):
            return False
        return cen.genre.get(sim.genre.get(a) or "", 0.0) > -2.0

    f, w = [t for t in fam if ok(t)], [t for t in new if ok(t)]
    return (f, w) if len({t.artists[0] for t in f + w}) >= 3 else (fam, new)


def _start(taste: Taste, sim, cen: Centre, fam: list, new: list, novelty: float, bases: dict, allowed, n: int,
           rng: random.Random) -> list[str]:
    """Nothing to lean on yet (a fresh wave, or everything so far was skipped): a few loved artists from
    different corners of the library; the reactions to them make the centre. Picks are taken out of
    `fam` / `new`; they are ordered so that neighbours fit each other (genre, language) as well as can be."""
    by_artist: dict[str, list[TrackRow]] = defaultdict(list)
    for t in fam:
        by_artist[t.artists[0]].append(t)
    arts = [a for a in by_artist if a not in cen.neg]
    weights = {a: math.exp(1.5 * taste.artist_score(a)) for a in arts}
    picked: list[str] = []
    chosen: list[str] = []
    k_new = min(len({t.artists[0] for t in new}), sum(rng.random() < novelty for _ in range(n)))
    k = min(n - k_new, 4)
    while arts and len(picked) < k:
        far = [a for a in arts if all(sim.sim(a, c) < 0.3 for c in chosen)] or arts
        a = rng.choices(far, [weights[x] for x in far])[0]
        arts.remove(a)
        tracks = [t for t in by_artist[a] if allowed(t) and not set(t.artists) & {x for i in picked for x in taste.tracks[i].artists}]
        if not tracks:
            continue
        mx = max(bases[t.id] for t in tracks)
        t = rng.choices(tracks, [math.exp((bases[t.id] - mx) / 0.5) for t in tracks])[0]
        chosen.append(a)
        picked.append(t.id)
        fam.remove(t)
    # the new ones: next to the picked artists, or to the most loved ones when (nearly) everything is to be new
    anchors = chosen if len(chosen) >= 2 else [*chosen, *sorted(weights, key=weights.get, reverse=True)[:15]]
    used = {a for i in picked for a in taste.tracks[i].artists}
    for _ in range(k_new):
        ok = [t for t in new if not used & set(t.artists) and t.artists[0] not in cen.neg and allowed(t)]
        if not ok:
            break
        w = [math.exp(4 * max((sim.sim(t.artists[0], a) for a in anchors), default=0.0) + bases[t.id]) for t in ok]
        t = rng.choices(ok, w)[0]
        used |= set(t.artists)
        picked.append(t.id)
        new.remove(t)
    # order: each next one the best fit to the one before
    rows = [taste.tracks[i] for i in picked[:n]]
    ordered = [rows.pop(0)] if rows else []
    while rows:
        p = ordered[-1].artists[0]
        nxt = max(rows, key=lambda t: sim.fit(p, t.artists[0]) + 0.5 * sim.sim(p, t.artists[0]))
        rows.remove(nxt)
        ordered.append(nxt)
    return [t.id for t in ordered]


def react(app: App, track_id: str, action: str) -> str:
    """How a cached «Поток» find went. Only like / «Добавить» put it into the library (decision 2026-12-02):
    finishing it is not a decision. Of those skipped early / disliked the last ten stay for ⏮, the rest of the heard ones until
    there is no room; all are listed in the «Поток» history."""
    from ..db.models import FlowHistory
    from . import cache

    with app.db.session() as s:
        t = s.get(Track, track_id)
        if t is not None and t.user_id == app.user_id and not t.deleted and not t.preview:
            return "added" if action in ("like", "add") else "noop"  # in the library already
        if t is None or t.user_id != app.user_id or t.deleted:
            h = s.scalar(select(FlowHistory).where(FlowHistory.user_id == app.user_id, FlowHistory.track_id == track_id))
            if h is None or action not in ("like", "add"):
                return "noop"
            cache.search_again(app, h)
            return "searching"
    if action in ("like", "add"):
        cache.heard(app, track_id, "like" if action == "like" else "finish")
        return "added" if cache.promote(app, track_id) else "noop"
    cache.heard(app, track_id, action)
    if action in ("skip", "dislike"):
        cache.drop_skipped(app)
        return "skipped"
    return "heard"
