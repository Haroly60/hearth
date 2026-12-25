"""A wave «by» an artist / album / track (owner 2026-12-23): it was started on purpose, so it stays with it to the end. Who may play:
  * the circle: they record together, or list each other as «related» (recs/feats.py) — whatever their genre and language;
    A partner who sings in another language (GONE.Fludd for bbno$, one song together) is a rare guest and brings nobody along;
  * the kind: the same genre AND the same sound AND the same language, no songs together needed.
Everybody else may not, however loved. A skip is about the song; two of the artist's own in a row take the artist out, but the wave
stays with their circle and kind (it used to go over to the common rules there: by Платина → Lxner, drowsyy, 44neverluv).

The sound is what tells kinds apart: «hip-hop» in the tags is Платина and Lxner alike, by the timbre of all their tracks they are at
−0.25, Платина and GONE.Fludd at +0.50 (recs/sound.py, `kin`: plain timbre called Lxner and zeekayo near to dekma, owner 2026-12-24).

A song together opens the door to the artist, not to any song of theirs: the song itself has to be of the mood of the wave
(`Sound.clash`; owner 2026-12-25, by a dekma track: the producer Takizava's sung «дизайнер», MAIIKI and drowsyy behind it). How strict that
is comes from the artist: all of dekma is alike, Платина sings anything.

The artist is chosen first, then the track, so 76 tracks of one do not outweigh 2 of another; the user's taste only orders the tracks
of one artist. A partner once in eight tracks, less the more they have been heard in this wave. «Знакомое / Новое» chooses
between the library and the finds, never at the price of the above: where the library has little that fits, the share of the finds
goes up (`share`) and the app shows it on the slider; moved back by hand (`sess.held`) it is kept to, even if the familiar side has to be
filled with what is merely the closest in the library. While finds are on their way the portion is short (`waiting`);
only when nothing is left to play (`must`) the language is given up, then the genre, the sound last."""

from __future__ import annotations

import math
import random
from collections import Counter
from dataclasses import replace

from ..context import App
from ..library.dedup import name_key

NEAR = 0.3  # in the circle
SURE = 0.5  # songs together or mutual «related»; weaker (a partner in common, a playlist) must not contradict in sound and language
SOUND, SOUND_UNSURE, SOUND_WEAK = 0.2, 0.3, 0.05  # likeness of all their tracks: the kind; the genre or language not known; a weak tie
CLASH = 0.3  # the mood of a song is another one (recs/sound.py, `clash`)
LANG = 0.3  # shares of the languages in common
OWN_SHARE, OWN_CAP, WINDOW = 0.35, 4, 10
GAP = 8  # tracks between two of one partner
FOREIGN_GAP, FOREIGN = 20, 2  # the same for one who sings in another language; and of all such in ten tracks
STEP = 0.1  # the slider is not moved for less
TIRED = 1.0  # per track already heard in this wave
AHEAD = 20  # tracks the library should be able to fill by itself
SHARE = (0.2, 0.8)  # the finds, when the library cannot


class Kind:
    """What the wave is about: genre, sound, languages — of the artist, and of the very track / album it was started by."""

    def __init__(self, app: App, taste, sim, sound, own: set[str], seed: dict):
        from . import feats, lang
        from .engine import titles_lang

        self.sim, self.sound, self.own = sim, sound, own
        self.langs = lang.by_track(app, taste.tracks)
        self.lang_of = lang.by_artist(self.langs, taste.tracks)
        some = Counter(taste.tracks[i].artists[0] for i in self.langs if taste.tracks[i].artists)
        for a, rec in feats.load(app).items():  # a song or two with lyrics say less than all the titles
            if some[a] < 3 and (x := titles_lang(a, rec)):
                old = self.lang_of.get(a)
                self.lang_of[a] = {k: (x.get(k, 0) + old.get(k, 0)) / 2 for k in {*x, *old}} if old else x
        by: dict[str, list[str]] = {}
        for t in taste.tracks.values():
            if t.artists:
                by.setdefault(t.artists[0], []).append(t.id)
        self.centre = {a: sound.mean(ids) for a, ids in by.items()}
        self.n = {a: sum(i in sound.row for i in ids) for a, ids in by.items()}
        mine = [i for a in own for i in by.get(a, [])]
        the = {"track": [seed.get("id")], "album": [t.id for t in taste.tracks.values() if t.album_id == seed.get("id")]}.get(seed["kind"], [])
        # only a guest here: the sound of the songs with them is better than knowing nothing (it was any «hip-hop» then, 2026-12-24)
        joint = [t.id for t in taste.tracks.values() if own & set(t.artists[1:])] if not mine else []
        self.ref = sound.mean(mine or joint, the)
        self.even = sound.even(mine, the) if mine or the else None
        self.off = {a: sum(sound.clash(self.even, i) for i in ids) / len(ids) for a, ids in by.items()}
        self.guessed = not mine and not the  # good for choosing among strangers, not for letting anybody in: half of it is the host's
        self.sure = min(1.0, sum(i in sound.row for i in mine or joint) / 3)  # by one song of theirs nobody is said to sound alike
        n: Counter = Counter()
        for a in own:
            for x, w in self.lang_of.get(a, {}).items():
                n[x] += w
        self.lang = {x: w / sum(n.values()) for x, w in n.items()}

    def alike(self, a: str) -> float | None:
        c = self.centre.get(a)
        # by one or two songs an artist is hardly known: a chance likeness counts for half
        return None if c is None or self.ref is None else (float(c @ self.ref) - self.off.get(a, 0.0)) * self.n[a] / (self.n[a] + 1) * self.sure

    def track(self, tid: str) -> float:
        return self.sound.to(self.ref, tid) - self.clash(tid)

    def clash(self, tid: str) -> float:
        return self.sound.clash(self.even, tid)

    def same_lang(self, a: str) -> bool:
        x = self.lang_of.get(a)
        return not x or not self.lang or sum(min(w, self.lang.get(k, 0.0)) for k, w in x.items()) >= LANG

    def foreign(self, a: str) -> bool:
        from . import lang

        return a not in self.own and lang.foreign(self.lang, self.lang_of.get(a))

    def genre(self, a: str) -> float | None:
        """None: not known for one of the two"""
        from .graph import genre_fit

        g = self.sim.genre.get(a)
        fits = [genre_fit(self.sim.genre.get(o), g) for o in self.own if g and self.sim.genre.get(o)]
        return max(fits) if fits else None

    def same(self, a: str, any_lang: bool = False) -> bool:
        s, g = self.alike(a), self.genre(a)
        if s is None or self.guessed or not (any_lang or self.same_lang(a)):
            return False
        return (g is None or g >= 0.7) and s >= (SOUND_UNSURE if g is None or not any_lang and a not in self.lang_of else SOUND)

    def contradicts(self, a: str) -> bool:
        s = self.alike(a)
        return not self.same_lang(a) or s is not None and s < SOUND_WEAK


def near(sim, cen, kind: Kind, arts: set[str]) -> dict[str, float]:
    """How close each artist that may play is; the others are not in it."""
    own = kind.own
    direct = {b: max((sim.sim(o, b) for o in own), default=0.0) for b in arts | set(cen.pos)}
    kept = [k for k, w in cen.pos.items() if k not in own and direct[k] >= SURE and w >= 0.05 and kind.off.get(k, 0.0) < CLASH and not kind.foreign(k)]
    out = {}
    for b, v in direct.items():
        if b in own:
            out[b] = 1.0
            continue
        w = max([v, *(0.8 * sim.sim(k, b) for k in kept)])  # a partner of a partner the user keeps: a bit less
        if v >= SURE or w >= NEAR and not kind.contradicts(b):
            out[b] = 0.4 * w if kind.foreign(b) else w
        if kind.same(b):
            out[b] = max(out.get(b, 0.0), 0.3 + 0.5 * kind.alike(b))
    return out


def share(novelty: float, own: int, partners: list[int]) -> float:
    """The share of finds this wave needs. `own`: tracks of the wave's artist in the library that may still play, `partners`: of
    each fitting artist. The user's own setting stands where the library can do it (and whenever it asks for more)."""
    can = min(own, OWN_SHARE * AHEAD) + sum(min(n, AHEAD / GAP) for n in partners)
    lack = 1 - min(1.0, can / AHEAD)
    need = min(SHARE[1], max(SHARE[0], round(lack * 20) / 20))
    return need if lack > 0.1 and need >= novelty + STEP - 1e-9 else novelty


def _draw(rng: random.Random, scored: list, temp: float):
    m = max(x for x, _ in scored)
    return rng.choices([y for _, y in scored], [math.exp((x - m) / temp) for x, _ in scored])[0]


def batch(app: App, taste, sess, sc, excl: set[str], n: int, rng: random.Random) -> list[str]:
    from . import engine as E
    from . import graph as G

    every, cen = sc.own, sc.cen
    own = every - cen.gone  # whose own songs may still play; the wave is about `every` in any case
    # both sides whatever the slider says: how much of each the wave needs is seen from what fits
    fam, new = E._pools(taste, replace(sess, novelty=max(sess.novelty, SHARE[0])), excl, n)
    if sess.seed["kind"] == "artist" and not any(every & set(t.artists) for t in taste.tracks.values()):
        return []  # nothing of theirs here yet (engine.needs_tracks)
    sim = G.build(app, taste, scene=True)
    kind = Kind(app, taste, sim, sc.sound, every, sess.seed)
    close = near(sim, cen, kind, {t.artists[0] for t in fam + new})
    # the wave is looked up and refilled around them and the partners that are kept, not around a chance track from outside
    pos = {a: w for a, w in cen.pos.items() if a not in every and close.get(a, 0) >= SURE}
    pos |= dict.fromkeys(every, max([1.0, *pos.values()]))
    sess.centre = {a: w / sum(pos.values()) for a, w in pos.items()}
    sess.gone = set(cen.gone)
    key = name_key(sess.seed.get("name", "")) if sess.seed["kind"] == "artist" else ""
    if key and key not in every:  # their page is a namesake's (engine.stand_ins): not a song of that one
        sess.instead = {taste.display.get(a, a) for a in every}
        fam, new = [t for t in fam if t.artists[0] != key], [t for t in new if t.artists[0] != key]

    heard: Counter = Counter()  # in this wave: the main artist in full, a guest by half
    for tid in sess.exclude[-60:]:
        if t := taste.tracks.get(tid):
            for i, a in enumerate(t.artists[:3]):
                heard[a] += 1.0 if i == 0 else 0.5
    seq = [t for tid in sess.recent[-WINDOW:] if (t := taste.tracks.get(tid))]
    mains = [t.artists[0] for tid in sess.exclude if (t := taste.tracks.get(tid)) and t.artists]
    songs = {E.song_key(t.title, (t.artists or [""])[0]) for t in seq}

    # nothing of their own yet, only a verse on somebody's song: that song is what the wave has of them
    guest = not any(t.artists[0] in own for t in taste.tracks.values() if t.artists)
    sess.bare = guest and sess.seed["kind"] == "artist"

    def by_them(t) -> bool:
        return t.artists[0] in own or guest and bool(own & set(t.artists))

    def ok(t, gap: int) -> bool:
        a = t.artists[0]
        if kind.foreign(a) and not every & set(t.artists) and (a in mains[-FOREIGN_GAP:] or sum(map(kind.foreign, mains[-WINDOW:])) >= FOREIGN):
            return False
        if a in cen.gone or cen.neg.get(a, 0) >= 1.0 or E.song_key(t.title, a) in songs:
            return False
        # a guest is heard as well: half a wave was «somebody & suziksss» (2026-12-24)
        if gap and any(set(x.artists[:3]) & set(t.artists[:3]) - every for x in seq[-min(gap, GAP):]):
            return False
        if a in own:
            return sum(x.artists[0] == a for x in seq[-(WINDOW - 1):]) < OWN_CAP
        return not gap or all(a != x.artists[0] for x in seq[-gap:])

    def track_score(t) -> float:
        prev = seq[-1] if seq else None
        foreign = kind.lang and (x := kind.langs.get(t.id)) and kind.lang.get(x, 0.0) < 0.05
        return (0.4 * math.tanh(taste.track_aff.get(t.id, 0)) + 0.3 * (t.liked > 0) - E.version_penalty(t.title) - taste.again(t.id)
                + 1.0 * kind.track(t.id) - 0.4 * bool(foreign)
                - E.recency_penalty(taste.last_played.get(t.id), sc.now) / 3
                + 0.4 * (sc.sound.pair(prev.id, t.id) if prev else 0.0)
                - 0.6 * bool(t.album_id and any(t.album_id == x.album_id for x in seq[-4:])))

    def pick(pool: list, artist_score, temp: float = 0.5):
        by: dict[str, list] = {}
        for t in pool:
            by.setdefault(t.artists[0], []).append(t)
        if not by:
            return None
        a = _draw(rng, [(artist_score(a) - min(taste.again(t.id) for t in ts), a) for a, ts in by.items()], temp)
        return _draw(rng, [(track_score(t), t) for t in by[a]], 0.4)

    def partner(a: str) -> float:
        return (1.5 * close.get(a, 0) + 0.8 * (kind.alike(a) or 0.0) - TIRED * heard[a] - 1.5 * cen.neg.get(a, 0)
                - E.W_SKIPS * taste.skip_share(a))

    def outside(a: str) -> float:
        """The user's love for them does not count."""
        g = kind.genre(a)
        return (4.0 * (kind.alike(a) or 0.0) + 1.0 * ((0.7 if g is None else g) - 1) + 0.5 * kind.same_lang(a)
                - TIRED * heard[a] - 1.5 * cen.neg.get(a, 0))

    def fits(t) -> bool:
        """One artist has songs of different kinds: without a tie to the wave the song itself has to be of its kind."""
        a = t.artists[0]
        if t.preview and kind.even is not None and t.id not in sc.sound.row:
            return False  # just downloaded: a moment later it is measured, and then it is known whether it fits
        if a not in close or kind.clash(t.id) >= CLASH:  # a song together does not make a slow sung one fit (Takizava by dekma)
            return False
        if max((sim.sim(o, a) for o in every), default=0) >= SURE:
            return True
        return kind.track(t.id) >= 0 and not any(g not in close and g not in every and kind.contradicts(g) for g in t.artists[1:3])  # nor by a guest

    def last_resort(sides: list):
        rest = [x for s in sides for x in s if x.artists[0] not in every and not by_them(x)]
        mine = [x for s in sides for x in s if by_them(x) and ok(x, 0)]
        # another language before the same few artists over and over (a small scene in a small library)
        if t := ((None if alone else pick(mine, partner))
                 or pick([x for x in rest if kind.same(x.artists[0], any_lang=True) and kind.track(x.id) >= 0 and ok(x, WINDOW)], outside, 0.2)
                 or pick([x for x in rest if fits(x) and ok(x, 3)], partner)):
            return t
        for gate in (lambda a: kind.alike(a) is None and (kind.genre(a) or 0) >= 0.7 and kind.same_lang(a),  # not measured yet
                     lambda a: (kind.alike(a) or 0) >= SOUND, lambda a: not kind.foreign(a), lambda a: True):
            for gap in (WINDOW, 1, 0):  # 0: a library of two artists, better one twice than silence
                if t := pick([x for x in rest if gate(x.artists[0]) and ok(x, gap)], outside, 0.2):
                    return t
        return pick(mine, partner)

    sess.misfit = {t.id for t in new if t.artists[0] not in every and kind.clash(t.id) >= CLASH}
    left: Counter = Counter(t.artists[0] for t in fam if t.artists[0] in own or fits(t))
    novelty = sess.share = sess.novelty if sess.held else share(sess.novelty, sum(k for a, k in left.items() if a in own),
                                 [k for a, k in left.items() if a not in every and a not in cen.gone and cen.neg.get(a, 0) < 1.0 and not kind.foreign(a)])
    # «100 % знакомое» and the library can do it: nothing is on its way, there is nobody to wait for
    alone = novelty < E.ONLY_FAMILIAR
    if alone:
        fam, new = E._pools(taste, sess, excl, n)
    out: list[str] = []
    opened = any(set(t.artists) & every for t in seq)
    while len(out) < n:
        sides = [new, fam] if rng.random() < novelty else [fam, new]
        first = not opened and not out
        kept = sess.held and sides[0] is fam and bool(fam) and not first  # as the user has set it: this one is from the library
        if kept:
            sides = [fam]
        theirs = [[t for t in s if by_them(t) and ok(t, 0)] for s in sides]
        if first and sess.instead:  # the song they are known by
            theirs = [[t for t in s if key in t.artists] or s for s in theirs]
        others = [[t for t in s if t.artists[0] not in every and not by_them(t) and fits(t) and ok(t, GAP)] for s in sides]
        after_own = bool(seq) and seq[-1].artists[0] in own
        two = len(seq) > 1 and all(x.artists[0] in own for x in seq[-2:])  # by the queue, not by the portion: short ones add up
        order = [theirs, others] if first or (not after_own and rng.random() < OWN_SHARE * 1.5) else [others, theirs]
        t = None
        # the side the slider has chosen first, whoever it is by: «theirs» with no finds of theirs went to the library, and the wave at
        # 50 % had 17 % of new songs (owner 2026-12-25). The wave opens with them whatever the side.
        turns = [(g, k) for g in order for k in range(len(sides))] if first else [(g, k) for k in range(len(sides)) for g in order]
        for group, k in turns:
            if group is theirs and (two or alone and after_own):
                continue  # two of theirs together while the partners are on their way, not five
            if t := pick(group[k], partner):
                break
        if t is None and (alone or kept or (sess.must and not out)):
            t = last_resort(sides)
        if t is None:
            break
        opened = True
        out.append(t.id)
        seq.append(t)
        songs.add(E.song_key(t.title, t.artists[0]))
        mains.append(t.artists[0])
        for i, a in enumerate(t.artists[:3]):
            heard[a] += 1.0 if i == 0 else 0.5
        (fam if t in fam else new).remove(t)
    sess.waiting = len(out) < n
    return out
