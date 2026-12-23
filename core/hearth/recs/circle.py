"""A wave «by» an artist / album / track (owner 2026-12-23): it is about them and their circle — who they record with, two
handshakes deep — not about what the user loves. In the common rules the loved artists won by three ways at once: by the habit
(«played one after another»), by the taste in the score and by sheer number (76 tracks of one against 2 of another), while the
partners were pushed down for a neighbouring genre tag or a title in Latin letters.

So here: the artist is chosen first, then the track; the taste only orders the tracks of one artist; a partner once in eight tracks,
and the less the more they have been heard in this wave. «Знакомое / Новое» chooses between the library and the finds, but
never at the price of the circle: when a side has nothing, the other one is taken. While finds are on their way the portion is
short (`waiting`); only when nothing is left to play (`must`) comes something alike from outside, in any language."""

from __future__ import annotations

import math
import random
from collections import Counter

from ..context import App

NEAR, NEAR_FEW, FEW = 0.3, 0.12, 4  # in the circle; the same when it has fewer artists than FEW
OWN_SHARE, OWN_CAP, WINDOW = 0.35, 4, 10
GAP = 8  # tracks between two of one partner
TIRED = 1.0  # per track already heard in this wave


def near(sim, cen, own: set[str], arts: set[str]) -> dict[str, float]:
    """How close each artist is: to the seed, or (a bit less) to a partner of theirs the user keeps."""
    base = {b: max((sim.sim(o, b) for o in own), default=0.0) for b in arts | set(cen.pos)}
    kept = [k for k, w in cen.pos.items() if k not in own and base[k] >= NEAR and w >= 0.05]
    out = {b: 1.0 if b in own else max([v, *(0.8 * sim.sim(k, b) for k in kept)]) for b, v in base.items()}
    # by what is known, not by what is downloaded: else Lxner (0.13) was let in for lack of finds
    if len({b for o in own for b, w in sim.neighbours(o).items() if w >= NEAR}) < FEW:
        out = {b: max(v, NEAR) if v >= NEAR_FEW else v for b, v in out.items()}
    return out


def _draw(rng: random.Random, scored: list, temp: float):
    m = max(x for x, _ in scored)
    return rng.choices([y for _, y in scored], [math.exp((x - m) / temp) for x, _ in scored])[0]


def batch(app: App, taste, sess, sc, excl: set[str], n: int, rng: random.Random) -> list[str] | None:
    """None: nothing is known about their circle and nothing will be — the common rules do it."""
    from . import engine as E
    from . import feats as F
    from . import graph as G

    own, cen = sc.own - sc.cen.gone, sc.cen
    fam, new = E._pools(taste, sess, excl, n)
    if sess.seed["kind"] == "artist" and not any(own & set(t.artists) for t in taste.tracks.values()):
        return []  # nothing of theirs here yet (engine.needs_tracks)
    sim = G.build(app, taste, scene=True)
    arts = {t.artists[0] for t in fam + new}
    close = near(sim, cen, own, arts)
    known, feats = G.load(app)["artists"], F.load(app)
    read = all(a in feats for a in own if (known.get(a) or feats.get(a) or {}).get("id"))
    # by what is known, not by what is here: at the start nothing of the circle may be downloaded yet
    if read and not any(w >= NEAR_FEW for o in own for w in sim.neighbours(o).values()):
        return None
    # the wave is looked up and refilled around them and the partners that are kept, not around a chance track from outside
    pos = {a: w for a, w in cen.pos.items() if a in own or close.get(a, 0) >= NEAR}
    sess.centre = {a: w / sum(pos.values()) for a, w in pos.items()} if pos else dict.fromkeys(own, 1 / len(own))

    heard: Counter = Counter()  # in this wave: the main artist in full, a guest by half
    for tid in sess.exclude[-60:]:
        if t := taste.tracks.get(tid):
            for i, a in enumerate(t.artists[:3]):
                heard[a] += 1.0 if i == 0 else 0.5
    seq = [t for tid in sess.recent[-WINDOW:] if (t := taste.tracks.get(tid))]
    songs = {E.song_key(t.title, (t.artists or [""])[0]) for t in seq}
    mine = [t.id for t in taste.tracks.values() if t.artists and t.artists[0] in own][:12]

    def ok(t, gap: int) -> bool:
        a = t.artists[0]
        if a in cen.gone or cen.neg.get(a, 0) >= 1.0 or E.song_key(t.title, a) in songs:
            return False
        if a in own:
            return sum(x.artists[0] == a for x in seq[-(WINDOW - 1):]) < OWN_CAP
        return all(a != x.artists[0] for x in seq[-gap:])

    def track_score(t) -> float:
        prev = seq[-1] if seq else None
        return (0.4 * math.tanh(taste.track_aff.get(t.id, 0)) + 0.3 * (t.liked > 0) - E.version_penalty(t.title)
                - E.recency_penalty(taste.last_played.get(t.id), sc.now) / 3 + E.W_SEED * sc.sound.pair(sc.seed_track, t.id)
                + E.W_NEXT * (sc.sound.pair(prev.id, t.id) if prev else 0.0) - 0.6 * bool(t.album_id and any(t.album_id == x.album_id for x in seq[-4:])))

    def pick(pool: list, artist_score):
        by: dict[str, list] = {}
        for t in pool:
            by.setdefault(t.artists[0], []).append(t)
        if not by:
            return None
        a = _draw(rng, [(artist_score(a), a) for a in by], 0.5)
        return _draw(rng, [(track_score(t), t) for t in by[a]], 0.4)

    def partner(a: str) -> float:
        return 2.0 * close.get(a, 0) - TIRED * heard[a] - 1.5 * cen.neg.get(a, 0) - E.W_SKIPS * taste.skip_share(a)

    def outside(a: str) -> float:
        """Alike in general: two steps away, the same kind of music, the same sound. The user's love for them does not count."""
        # through a partner; not «lists them, but is not listed back» (Lxner → Clonnex): that is no reason to be first
        hop2 = max((close.get(c, 0) * w for c, w in sim.neighbours(a).items() if c not in own), default=0.0)
        kind = max(G.genre_fit(sim.genre.get(o), sim.genre.get(a)) for o in own)
        ids = [t.id for t in fam + new if t.artists[0] == a][:5]
        snd = [sc.sound.pair(m, i) for m in mine for i in ids]
        return 2.0 * hop2 + 1.5 * (kind - 1) + 1.5 * (sum(snd) / len(snd) if snd else 0) - TIRED * heard[a] - 1.5 * cen.neg.get(a, 0)

    # «100 % знакомое»: nothing is on its way, there is nobody to wait for
    alone = sess.novelty < E.ONLY_FAMILIAR
    out: list[str] = []
    opened = any(set(t.artists) & own for t in seq)
    while len(out) < n:
        sides = [new, fam] if rng.random() < sess.novelty else [fam, new]
        theirs = [[t for t in s if t.artists[0] in own and ok(t, 0)] for s in sides]
        others = [[t for t in s if t.artists[0] not in own and close.get(t.artists[0], 0) >= NEAR and ok(t, GAP)] for s in sides]
        after_own = bool(seq) and seq[-1].artists[0] in own
        two = len(seq) > 1 and all(x.artists[0] in own for x in seq[-2:])  # by the queue, not by the portion: short ones add up
        first = not opened and not out
        order = [theirs, others] if first or (not after_own and rng.random() < OWN_SHARE * 1.5) else [others, theirs]
        t = None
        for group in order:
            if group is theirs and two and not alone:
                continue  # two of theirs together while the partners are on their way, not five
            if t := next((p for s in group if (p := pick(s, partner))), None):
                break
        if t is None and (alone or (sess.must and not out)):
            again = [x for s in sides for x in s if x.artists[0] not in own and close.get(x.artists[0], 0) >= NEAR and ok(x, 3)]
            t = (pick([x for s in theirs for x in s], partner) or pick(again, partner)
                 or next((p for gap in (WINDOW, 1) if (p := pick([x for s in sides for x in s if x.artists[0] not in own and ok(x, gap)], outside))), None))
        if t is None:
            break
        opened = True
        out.append(t.id)
        seq.append(t)
        songs.add(E.song_key(t.title, t.artists[0]))
        for i, a in enumerate(t.artists[:3]):
            heard[a] += 1.0 if i == 0 else 0.5
        (fam if t in fam else new).remove(t)
    sess.waiting = len(out) < n
    return out
