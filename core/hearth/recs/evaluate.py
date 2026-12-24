"""`hearth eval flow`: «Поток»'s rules against the real history (reads only). Every judged track of a past wave gets the
score the rules would give it, knowing only what came before it. The measure is AUC: how often a track that was played
to the end scores above one that was skipped in the first 30 s (0.5 = a coin). And how even the steps are: the likeness
of neighbours in portions the rules make now.

Read with care: the history was itself picked by older rules, and a few dozen skips give a wide interval. A change is
worth keeping when it is better in most rows, not when one number moves by 0.01."""

from __future__ import annotations

import random
from collections import defaultdict

import numpy as np
from sqlalchemy import select

from ..context import App
from ..db.models import PlayEvent
from ..stats.metrics import EARLY_SKIP_MS
from . import engine as E
from . import graph as G
from .sound import Sound

GAP_MS = 90 * 60_000  # a longer pause: another session


def auc(score: np.ndarray, good: np.ndarray) -> float:
    a, b = score[good], score[~good]
    if not len(a) or not len(b):
        return float("nan")
    return float((a[:, None] > b[None]).mean() + 0.5 * (a[:, None] == b[None]).mean())


def _seed(ctx: str | None) -> dict | None:
    kind, _, rest = (ctx or "").partition(":")
    if kind in ("track", "album"):
        return {"kind": kind, "id": rest}
    if kind == "artist" and not rest.endswith(":only"):
        return {"kind": "artist", "name": rest}
    return None


def replay(app: App) -> list[dict]:
    """One row per judged wave track: the parts of its score, whether it was finished, whether it was its first play."""
    with app.db.session() as s:
        sound = Sound(app, E.load_taste(s, app.user_id).tracks)
        events = [(e.started_at, e.track_id, e.listened_ms, e.end_reason, e.source, e.context_id) for e in s.scalars(
            select(PlayEvent).where(PlayEvent.user_id == app.user_id).order_by(PlayEvent.started_at))]
    out: list[dict] = []
    heard: set[str] = set()
    feedback: list[dict] = []
    recent: list[str] = []
    last, was = 0, None
    for at, tid, ms, why, src, ctx in events:
        first = tid not in heard
        heard.add(tid)
        if src != "wave":
            continue
        if at - last > GAP_MS or ctx != was:
            feedback, recent = [], []
        last, was = at, ctx
        event = {"finished": "finish", "next_auto": "finish"}.get(why) or (
            None if why == "stopped" else "skip" if ms < EARLY_SKIP_MS else "played")
        if event in ("finish", "skip") and ctx != "new" and not (ctx or "").endswith(":only") and (feedback or _seed(ctx)):
            with app.db.session() as s:
                taste = E.load_taste(s, app.user_id, at, replay=True)
            t = taste.tracks.get(tid)
            if t and t.artists:
                sess = E.FlowSession(feedback=feedback[-40:], recent=recent[-10:], seed=_seed(ctx))
                sc = E.Scorer(app, taste, sess, at, sound, G.build(app, taste))
                v, prev = sc.view(t), taste.tracks.get(recent[-1]) if recent else None
                pair, by = sound.pair(prev.id if prev else None, tid), sound.pair(sc.seed_track, tid)
                skips = -taste.skip_share(t.artists[0])
                out.append({"rest": 3.0 * v.rel + 1.5 * (v.fit - 1) + sc.base(t) + sc.after(t, prev)
                            - E.W_NEXT * pair - E.W_SEED * by - E.W_SKIPS * skips,
                            "pair": pair, "by": by, "skips": skips, "count": -0.15 * taste.early_skips.get(t.artists[0], 0),
                            "good": event == "finish", "first": first})
        if event:
            feedback.append({"track_id": tid, "event": event})
        recent.append(tid)
    return out


def steps(app: App, portions: int = 40) -> dict[str, float]:
    """The likeness (−1 … 1) of neighbours in waves by random library tracks."""
    with app.db.session() as s:
        tracks = E.load_taste(s, app.user_id).tracks
        sound = Sound(app, tracks)
        ids = sorted(t.id for t in tracks.values() if not t.preview and t.id in sound.row)
    if not ids:
        return {}
    rng = random.Random(1)
    likeness, artists = [], []
    with app.db.session() as s:
        tracks = E.load_taste(s, app.user_id).tracks
    for k in range(portions):
        start = rng.choice(ids)
        got = [start, *E.flow_batch(app, E.FlowSession(novelty=0.0, exclude=[start], recent=[start], seed={"kind": "track", "id": start}), 8, seed=k)]
        likeness += [sound.pair(a, b) for a, b in zip(got, got[1:], strict=False)]
        artists.append(len({tracks[t].artists[0] for t in got}) / len(got))
    return {"likeness of neighbours": float(np.mean(likeness)), "different artists in a portion": float(np.mean(artists))}


def report(app: App) -> str:
    rows = replay(app)
    if not rows:
        return "no judged wave tracks in the history"
    a = {k: np.array([r[k] for r in rows]) for k in rows[0]}
    lines = [f"tracks {len(rows)}, skipped early {int((~a['good']).sum())}"]
    old = a["rest"] + a["count"]
    variants = {"before 2026-12-08": old, "skips by share": a["rest"] + E.W_SKIPS * a["skips"],
                "sound only": a["pair"] + a["by"],
                "now": a["rest"] + E.W_SKIPS * a["skips"] + E.W_NEXT * a["pair"] + E.W_SEED * a["by"]}
    half = np.arange(len(rows)) < len(rows) // 2
    groups = {"all": np.ones(len(rows), bool), "older half": half, "newer half": ~half, "first play": a["first"]}
    rng = np.random.default_rng(0)
    picks = [rng.integers(0, len(rows), len(rows)) for _ in range(500)]
    lines.append(f"{'AUC':36}" + "".join(f"{g:>12}" for g in groups) + "   better than before")
    for name, v in variants.items():
        better = np.mean([auc(v[i], a["good"][i]) > auc(old[i], a["good"][i]) for i in picks])
        lines.append(f"{name:36}" + "".join(f"{auc(v[m], a['good'][m]):12.3f}" for m in groups.values()) + f"   {better:.0%}")
    now = E.W_NEXT, E.W_SEED
    table: dict[str, dict[str, float]] = defaultdict(dict)
    for name, w in (("without sound", (0.0, 0.0)), ("now", now)):
        E.W_NEXT, E.W_SEED = w
        try:
            table[name] = steps(app)
        finally:
            E.W_NEXT, E.W_SEED = now
    for k in table["now"]:
        lines.append(f"{k}: without sound {table['without sound'][k]:.3f}, now {table['now'][k]:.3f}")
    return "\n".join(lines)
