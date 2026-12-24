"""Handshakes (owner 2026-12-23): who records with whom. X has a song with Y, Y has one with Z — X and Z are likely one scene.

Deezer's «related artists» are poor for a small artist: for Clonnex they are Нервы, Сметана band, Валентин Стрыкало, and not one of
the 20 lists him back; his features (Golubenko, Asteria, 6arelyhuman, Galen Tipton) are exactly his scene. Deezer also
has no «top tracks» for such artists, so the wave by them never got a new song of theirs: the tracks of the newest releases do.

Only for the artists the wave is about now, in the background: per artist one list + ≤ 30 releases, for ≤ 10 partners one
list + ≤ 10 releases, ≤ 10 related × 3 — about 150 small requests, 15–25 s once in two weeks (Deezer allows 10 a second).
What was read is kept short in reports/flow_feats.json (a few KB per artist), the answers themselves are not cached."""

from __future__ import annotations

import logging
import threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

from ..context import App
from ..db.ops import now_ms
from ..library.dedup import name_key
from ..textio import read_json, write_json
from .graph import family, genre_fit

log = logging.getLogger("hearth.recs")
FRESH_MS = 14 * 86_400_000
OWN, PARTNER = 30, 10  # releases read
PARTNERS, RELATED, TRACKS, OWN_TRACKS = 10, 10, 15, 45
MUTUAL = 0.7  # `kin` this heavy is listed by both sides (related_weight)
CROWD = 5  # more names on a release: a compilation, or a namesake's page glued on by Deezer (drowsyy: 30 strangers)
KEEP = 400  # artists in the file, the oldest go
_lock = threading.Lock()
_mem: dict = {"key": None, "data": {}}


def _path(app: App):
    return app.cfg.data_dir / "reports" / "flow_feats.json"


def load(app: App) -> dict[str, dict]:
    """artist key -> {id, name, at, n, genre, with: {key: [songs, id, name]}, tracks: [Deezer tracks], kin: [[key, id, weight, genre]]}"""
    p = _path(app)
    try:
        key = (str(p), p.stat().st_mtime_ns)
        if _mem["key"] != key:
            d = read_json(p)
            _mem.update(key=key, data=d if isinstance(d, dict) else {})
        return _mem["data"]
    except (OSError, ValueError):
        return {}


def _save(app: App, new: dict[str, dict]) -> None:
    with _lock:
        d = {**load(app), **new}
        if len(d) > KEEP:
            d = dict(sorted(d.items(), key=lambda x: -x[1].get("at", 0))[:KEEP])
        _path(app).parent.mkdir(parents=True, exist_ok=True)
        write_json(_path(app), d)


def _fresh(rec: dict | None, n: int) -> bool:
    return bool(rec) and rec.get("n", 0) >= n and now_ms() - rec.get("at", 0) < FRESH_MS


def read_artist(g, aid: int, name: str, n: int) -> dict | None:
    """None: Deezer did not answer (asked again next time)."""
    albums = g.releases(aid)
    if albums is None:
        return None
    k = name_key(name)
    partners: dict[str, list] = {}
    genres: Counter = Counter()
    tracks, seen = [], set()
    for a in albums[:n]:
        d = g.release(a["id"])
        if not d or d.get("error"):
            continue
        people = [c for c in d.get("contributors") or [] if c.get("id") and c.get("name")]
        if len(people) > CROWD:
            continue
        for x in ((d.get("genres") or {}).get("data") or [])[:1]:
            genres[x.get("name")] += 1
        for c in people:
            ck = name_key(c["name"])
            if ck and ck != k:
                p = partners.setdefault(ck, [0, c["id"], c["name"]])
                p[0] += 1
        for t in ((d.get("tracks") or {}).get("data") or [])[:3]:
            if len(tracks) < (OWN_TRACKS if n >= OWN else TRACKS) and t.get("id") and t["id"] not in seen and (t.get("artist") or {}).get("name"):
                seen.add(t["id"])
                tracks.append({**{q: t.get(q) for q in ("id", "title", "title_version", "duration", "explicit_lyrics",
                                                        "explicit_content_lyrics", "preview")},
                               "readable": t.get("readable", True), "artist": {"name": t["artist"]["name"]},
                               "album": {"id": d.get("id"), "title": d.get("title"), "cover_medium": d.get("cover_medium")}})
    return {"id": aid, "name": name, "at": now_ms(), "n": n, "genre": genres.most_common(1)[0][0] if genres else None,
            "with": partners, "tracks": tracks}


def related_weight(mutual: bool, rank: int, ga: str | None, gb: str | None) -> float:
    """How far «related» is to be believed (families, not tags). Listed by both sides: fully. One way: only as a hint, by the genre."""
    w = 0.9 - 0.02 * rank
    if mutual:
        return w
    if not ga or not gb:
        return 0.3 * w
    return {1.0: 0.6, 0.7: 0.35}.get(genre_fit(ga, gb), 0.1) * w


def _kin(g, aid: int, key: str, genre: str | None) -> list[list]:
    def one(x):
        i, r = x
        back = {name_key(b.get("name", "")) for b in g.related(r["id"], 20)}
        gr = None
        if t := next(iter(g.top(r["id"], 1)), None):
            d = g.release((t.get("album") or {}).get("id")) or {}
            gr = next((q.get("name") for q in (d.get("genres") or {}).get("data") or []), None)
        return [name_key(r.get("name", "")), r["id"], round(related_weight(key in back, i, family(genre), family(gr)), 3), gr]

    with ThreadPoolExecutor(4) as pool:
        return [x for x in pool.map(one, enumerate(g.related(aid, RELATED))) if x[0]]


def best_partners(rec: dict, n: int = PARTNERS) -> list[tuple[str, list]]:
    """the most shared songs first; the newest release first among equals (the order they were read in)"""
    return sorted((rec.get("with") or {}).items(), key=lambda x: -x[1][0])[:n]


def update(app: App, g, ids: dict[str, tuple[int, str]]) -> int:
    """`ids`: the centre's artists, key -> (Deezer id, name). Both handshakes; returns how many artists were read."""
    done = 0
    for k, (aid, name) in ids.items():
        have = load(app)
        rec = have.get(k)
        if not _fresh(rec, OWN) or "kin" not in rec or rec.get("id") != aid:
            rec = read_artist(g, aid, name, OWN)
            if rec is None:
                continue
            rec["kin"] = _kin(g, aid, k, rec["genre"])
            _save(app, {k: rec})  # what is known already serves the next portion
            done += 1
        todo = [(pk, p) for pk, p in best_partners(rec) if not _fresh(have.get(pk), PARTNER)]
        with ThreadPoolExecutor(4) as pool:
            got = list(pool.map(lambda x: (x[0], read_artist(g, x[1][1], x[1][2], PARTNER)), todo))
        old = load(app)  # whom Deezer relates them to is not read here, and is not to be forgotten (engine.stand_ins)
        new = {pk: {**r, **({"kin": old[pk]["kin"]} if "kin" in (old.get(pk) or {}) else {})} for pk, r in got if r}
        if new:
            _save(app, new)
            done += len(new)
    return done
