"""Artist similarity for «Поток» (rework 2026-12-04): who sounds «next to» whom.

No audio embeddings: similarity is put together from what we have —
  * who records with whom, two handshakes deep (recs/feats.py);
  * Deezer «related artists» (by rank), and the edges a «Поток» find came by (radio / related of X): in full only when both
    sides list each other, else a hint weighed by the genre (2026-12-23);
  * features (two artists on one track), the user's own playlists, plays that followed each other
    without a skip (the user's own «goes together»);
  * genre family (file tag, else the Deezer album genre) and the language of the titles (Cyrillic or not):
    these do not make artists similar, they mark the jumps that would sound odd (rap → ambient).

The Deezer part is fetched in the background (FlowService, only while «Поток» is in use) and kept in
reports/flow_graph.json; the user's part is computed from the database on every portion (cheap).
"""

from __future__ import annotations

import re
import threading
from collections import Counter, defaultdict
from pathlib import Path

from sqlalchemy import select

from ..context import App
from ..db.models import Playlist, PlaylistItem
from ..db.ops import now_ms
from ..library.dedup import name_key
from ..textio import read_json, write_json

REFRESH_MS = 14 * 86_400_000  # related lists change slowly
_LOCK = threading.Lock()
_mem: dict = {"mtime": None, "data": None}

# ---------------------------------------------------------------- genre families

_FAMILIES = (  # substring of the lower-cased tag / Deezer genre name → family; first hit wins
    ("hyperpop", "hyperpop"), ("rap", "hiphop"), ("hip", "hiphop"), ("trap", "hiphop"), ("drill", "hiphop"),
    ("r&b", "rnb"), ("rnb", "rnb"), ("soul", "rnb"), ("funk", "rnb"),
    ("metal", "rock"), ("rock", "rock"), ("grunge", "rock"), ("punk", "rock"), ("emo", "rock"),
    ("alternative", "rock"), ("indie", "rock"),
    ("electro", "electronic"), ("dance", "electronic"), ("house", "electronic"), ("techno", "electronic"),
    ("edm", "electronic"), ("dubstep", "electronic"), ("phonk", "electronic"), ("ambient", "ambient"),
    ("classical", "classical"), ("jazz", "jazz"), ("blues", "jazz"), ("reggae", "reggae"),
    ("folk", "folk"), ("country", "folk"), ("chanson", "chanson"), ("шансон", "chanson"),
    ("soundtrack", "soundtrack"), ("films", "soundtrack"), ("pop", "pop"),
)
# families that sit fine next to each other (a step, not a jump)
_NEAR = {frozenset(p) for p in (("hiphop", "hyperpop"), ("hiphop", "rnb"), ("pop", "hyperpop"), ("pop", "rnb"),
                                 ("pop", "electronic"), ("hyperpop", "electronic"), ("pop", "rock"),
                                 ("hiphop", "electronic"), ("ambient", "electronic"), ("folk", "rock"),
                                 ("jazz", "rnb"), ("soundtrack", "ambient"), ("soundtrack", "classical"))}


def family(tag: str | None) -> str | None:
    t = (tag or "").lower()
    if not t:
        return None
    for sub, fam in _FAMILIES:
        if sub in t:
            return fam
    return None


FAMILY_LABEL = {"hiphop": "Хип-хоп", "hyperpop": "Гиперпоп", "rnb": "R&B / соул", "rock": "Рок / альтернатива",
                "electronic": "Электроника", "ambient": "Эмбиент", "classical": "Классика", "jazz": "Джаз / блюз",
                "reggae": "Регги", "folk": "Фолк / кантри", "chanson": "Шансон", "soundtrack": "Саундтреки", "pop": "Поп"}


def genre_label(tag: str | None) -> str:
    """For people: one name per family («rusrap», «Rap/Hip Hop», «rap» → «Хип-хоп»), else the tag as is."""
    f = family(tag)
    return FAMILY_LABEL.get(f, tag or "") if f else (tag or "")


def genre_fit(a: str | None, b: str | None) -> float:
    """1 same family / unknown, 0.7 neighbouring families, 0.25 a real jump."""
    if not a or not b or a == b:
        return 1.0
    return 0.7 if frozenset((a, b)) in _NEAR else 0.25


_CYR = re.compile(r"[а-яё]", re.I)
_LAT = re.compile(r"[a-z]", re.I)


def script_of(text: str) -> int:
    """+1 Cyrillic, −1 Latin, 0 neither / both."""
    c, l_ = bool(_CYR.search(text)), bool(_LAT.search(text))
    return 1 if c and not l_ else -1 if l_ and not c else 0


# ---------------------------------------------------------------- the stored Deezer part

def _path(app: App) -> Path:
    return app.cfg.data_dir / "reports" / "flow_graph.json"


def load(app: App) -> dict:
    """{"artists": {key: {"id", "genre", "related": [[key, rank]], "at"}}, "extra": {key: {key: w}}}"""
    p = _path(app)
    try:
        mt = p.stat().st_mtime
    except OSError:
        return {"artists": {}, "extra": {}}
    if _mem["mtime"] != mt:
        try:
            d = read_json(p)
            assert isinstance(d, dict)
        except (OSError, ValueError, AssertionError):
            d = {}
        d.setdefault("artists", {})
        d.setdefault("extra", {})
        _mem.update(mtime=mt, data=d)
    return _mem["data"]


def _save(app: App, d: dict) -> None:
    p = _path(app)
    p.parent.mkdir(parents=True, exist_ok=True)
    write_json(p, d)


def add_edges(app: App, edges: list[tuple[str, str, float]]) -> None:
    """Edges learnt while finding new tracks: «found via the radio / related list of X»."""
    if not edges:
        return
    with _LOCK:
        d = load(app)
        d = {"artists": d["artists"], "extra": {k: dict(v) for k, v in d["extra"].items()}}
        for a, b, w in edges:
            if a and b and a != b:
                d["extra"].setdefault(a, {})[b] = max(w, d["extra"].get(a, {}).get(b, 0.0))
        _save(app, d)


def update(app: App, taste, graph, limit: int | None = None) -> int:
    """Fetch Deezer id, genre and related artists for the artists that miss them (or are stale).
    Network, but every call goes through the shared HTTP cache; returns how many artists were done."""
    now = now_ms()
    with _LOCK:
        d = load(app)
        arts = {k: dict(v) for k, v in d["artists"].items()}
        extra = d["extra"]
    todo: dict[str, int] = {}  # artist key -> a Deezer track id of theirs
    for tr in taste.tracks.values():
        if not tr.deezer_id or not tr.artists:
            continue
        k = tr.artists[0]
        if k in todo:
            continue
        a = arts.get(k)
        if a is None or now - a.get("at", 0) > REFRESH_MS:
            todo[k] = tr.deezer_id
    done = 0
    for k, dz_track in todo.items():
        if limit is not None and done >= limit:
            break
        j = graph.get(f"/track/{dz_track}")
        art = j.get("artist") or {}
        rec = {"at": now, "id": None, "genre": None, "related": []}
        if art.get("id") and name_key(art.get("name", "")) == k:
            rec["id"] = art["id"]
            rel = graph.related(art["id"], 20)
            rec["related"] = [[name_key(r.get("name", "")), i] for i, r in enumerate(rel) if r.get("name")]
        alb = (j.get("album") or {}).get("id")
        if alb:
            gs = (graph.get(f"/album/{alb}").get("genres") or {}).get("data") or []
            rec["genre"] = gs[0].get("name") if gs else None
        arts[k] = rec
        done += 1
        if done % 25 == 0:  # keep what is done if the app closes midway
            with _LOCK:
                _save(app, {"artists": arts, "extra": load(app)["extra"]})
    if done:
        with _LOCK:
            _save(app, {"artists": arts, "extra": load(app)["extra"] or extra})
    return done


# ---------------------------------------------------------------- similarity in memory

HABIT_ODD = 0.3

class Sim:
    """sim(a, b) in 0..1 (1 for the same artist), plus genre family and title language per artist."""

    def __init__(self) -> None:
        self.edges: dict[str, dict[str, float]] = defaultdict(dict)
        self.genre: dict[str, str | None] = {}
        self.script: dict[str, float] = {}  # −1 Latin … +1 Cyrillic

    def _add(self, a: str, b: str, w: float) -> None:
        if not a or not b or a == b or w <= 0:
            return
        for x, y in ((a, b), (b, a)):
            old = self.edges[x].get(y, 0.0)
            self.edges[x][y] = 1 - (1 - old) * (1 - min(w, 0.95))  # independent evidence adds up

    def sim(self, a: str, b: str) -> float:
        return 1.0 if a == b else self.edges.get(a, {}).get(b, 0.0)

    def neighbours(self, a: str) -> dict[str, float]:
        return self.edges.get(a, {})

    def fit(self, a: str, b: str) -> float:
        """How natural b sounds after / next to a, apart from similarity: genre family and language."""
        g = genre_fit(self.genre.get(a), self.genre.get(b))
        sa, sb = self.script.get(a, 0.0), self.script.get(b, 0.0)
        lang = 0.75 if sa * sb < -0.25 else 1.0  # a Russian-titled artist next to an English-titled one
        return g * lang


ONE_WAY = 0.5  # `scene`: «related» that only one side lists

def build(app: App, taste, scene: bool = False) -> Sim:
    """The full similarity: stored Deezer part + the user's own signals (from `taste`). `scene`, for a wave «by» somebody: only
    who belongs together by itself (songs together, mutual «related», the user's playlists). Not what was played one after
    another: that made everybody the user loves «close» to a Ukrainian rapper (owner 2026-12-23), mostly by the wave's own doing."""
    from . import feats as F

    sim = Sim()
    d = load(app)
    feats = F.load(app)
    _genres(sim, d, feats, taste)
    related = {a: {b for b, _ in rec.get("related") or []} for a, rec in d["artists"].items()}

    def believed(a: str, b: str, rank: int = 0) -> float:
        mutual = b in related.get(a, ()) and a in related.get(b, ())
        return F.related_weight(mutual, rank, sim.genre.get(a), sim.genre.get(b)) * (ONE_WAY if scene and not mutual else 1.0)

    for a, rec in d["artists"].items():
        if "kin" in (feats.get(a) or {}):
            continue  # checked against the other side one by one
        for b, rank in rec.get("related") or []:
            sim._add(a, b, believed(a, b, rank))
    for a, bs in ({} if scene else d["extra"]).items():
        checked = {x[0]: x[2] for x in (feats.get(a) or {}).get("kin") or []}
        for b, w in bs.items():
            sim._add(a, b, w * checked.get(b, believed(a, b)))
    # songs together, and a partner in common (less if that one records with everybody)
    for a, rec in feats.items():
        for b, _, w, _g in rec.get("kin") or []:
            sim._add(a, b, w if not scene or w >= F.MUTUAL else ONE_WAY * w)
        near = F.best_partners(rec, 15)
        for b, (n, *_x) in near:
            sim._add(a, b, min(0.9, 0.65 + 0.05 * n))
        share = 0.35 * min(1.0, 6 / max(1, len(rec.get("with") or {})))
        for i, (b, _p) in enumerate(near):
            for c, _q in near[i + 1:]:
                sim._add(b, c, share)
    # features
    for t in taste.tracks.values():
        for b in t.artists[1:3]:
            sim._add(t.artists[0], b, 0.7)
    # plays that followed each other (≤ 15 min apart, the first one not skipped early)
    pairs: Counter = Counter()
    seq = [] if scene else taste.sequence
    for (t0, a0, ok0), (t1, a1, _) in zip(seq, seq[1:], strict=False):
        if ok0 and a0 and a1 and a0 != a1 and 0 <= t1 - t0 < 15 * 60_000 + 600_000:
            pairs[frozenset((a0, a1))] += 1
    for p, n in pairs.items():
        a, b = tuple(p)
        # «one after another» is weak where the genres differ or are not known: Земфира, once put after Clonnex by «Поток»
        # itself, was «close» to him from then on. Not counting it at all is worse (`hearth eval flow`, 2026-12-23)
        ga, gb = sim.genre.get(a), sim.genre.get(b)
        sim._add(a, b, min(0.5, 0.12 * n) * (1.0 if ga and gb and genre_fit(ga, gb) >= 0.7 else HABIT_ODD))
    # the user's playlists: artists put together by hand
    with app.db.session() as s:
        rows = s.execute(select(PlaylistItem.playlist_id, PlaylistItem.track_id)
                         .join(Playlist, Playlist.id == PlaylistItem.playlist_id)
                         .where(Playlist.user_id == app.user_id, Playlist.deleted.is_(False),
                                PlaylistItem.deleted.is_(False))).all()
    by_pl: dict[str, set[str]] = defaultdict(set)
    for pid, tid in rows:
        t = taste.tracks.get(tid)
        if t and t.artists:
            by_pl[pid].add(t.artists[0])
    together: Counter = Counter()
    for arts in by_pl.values():
        if 2 <= len(arts) <= 60:  # a huge «everything» playlist says little
            al = sorted(arts)
            for i, a in enumerate(al):
                for b in al[i + 1:]:
                    together[(a, b)] += 1
    for (a, b), n in together.items():
        sim._add(a, b, min(0.45, 0.2 * n))
    return sim


def _genres(sim: Sim, d: dict, feats: dict, taste) -> None:
    # genre family: the file tag where most of the artist's tracks agree, else Deezer's album genre
    tags: dict[str, Counter] = defaultdict(Counter)
    script: dict[str, list[int]] = defaultdict(list)
    for t in taste.tracks.values():
        if not t.artists:
            continue
        a = t.artists[0]
        if (f := family(t.genre)) is not None:
            tags[a][f] += 1
        script[a].append(script_of(f"{t.title} {t.names[0] if t.names else ''}"))
    kin = {x[0]: x[3] for rec in feats.values() for x in rec.get("kin") or []}
    for a in {*tags, *d["artists"], *feats, *kin}:
        if tags.get(a):
            sim.genre[a] = tags[a].most_common(1)[0][0]
        else:
            sim.genre[a] = next((f for g in ((d["artists"].get(a) or {}).get("genre"), (feats.get(a) or {}).get("genre"), kin.get(a))
                                 if (f := family(g))), None)
    sim.script = {a: sum(v) / len(v) for a, v in script.items() if v}
