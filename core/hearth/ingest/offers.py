"""What waits in «Проверить» → «Найденное» (owner 2026-12-22: left unanswered and asked for again, the same SoundCloud
version was offered a second time).

One song — one offer. A song asked for again (from «Поиск», or «Искать ещё») is searched anew, the old offer stays
until that search ends; then one row is left: the better version of the two, with a note what the search gave.
«Отклонить» is about the version, not the song: it is remembered for the song (this device), so no later search brings
that very version back, until the user asks for the refused ones."""

from __future__ import annotations

import copy
import json
import shutil
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import IngestItem, LocalState
from ..db.ops import now_ms
from ..library.dedup import _title_key, name_key
from .canon import Canon

ASKED = ("search", "spotify", "csv", "replace", "audit")  # what the user asked for and answers in «Проверить»
NEAR_MS = 5000
KEEP = ("playlist", "place", "shared_key")  # where the track must go: an answer to either request does it


def key(c: dict) -> str:
    return f"{c.get('source')}:{c.get('id')}"


# ---------------------------------------------------------------- refused versions

def _state(canon: Canon) -> str:
    return f"refused:{_title_key(canon.title)}|{name_key(canon.artists[0]) if canon.artists else ''}"


def refused(s: Session, canon: Canon) -> list[str]:
    row = s.get(LocalState, _state(canon))
    return json.loads(row.value) if row is not None else []


def _save(s: Session, canon: Canon, keys: set[str]) -> None:
    row = s.get(LocalState, _state(canon))
    if keys:
        s.merge(LocalState(key=_state(canon), value=json.dumps(sorted(keys))))
    elif row is not None:
        s.delete(row)


def refuse(s: Session, it: IngestItem) -> None:
    c = it.candidate_json or {}
    if it.canon_json and c.get("source"):
        canon = Canon.from_json(copy.deepcopy(it.canon_json))
        _save(s, canon, {*refused(s, canon), key(c)})


def unrefuse(s: Session, it: IngestItem, every: bool = False) -> None:
    if not it.canon_json:
        return
    canon = Canon.from_json(copy.deepcopy(it.canon_json))
    left = set() if every else {k for k in refused(s, canon) if k != key(it.candidate_json or {})}
    _save(s, canon, left)
    canon.extra["exclude"] = [] if every else [k for k in canon.extra.get("exclude") or [] if k in left]
    it.canon_json = canon.to_json()


# ---------------------------------------------------------------- one song, one offer

def _same(a: IngestItem, b: IngestItem) -> bool:
    # «уже в библиотеке» keeps the track it found in replace_track_id: nothing is replaced there
    ra, rb = (None if (i.candidate_json or {}).get("already") else i.replace_track_id for i in (a, b))
    if ra or rb:
        return ra == rb
    x, y = a.canon_json or {}, b.canon_json or {}
    if not x or not y or (x.get("extra") or {}).get("again") or (y.get("extra") or {}).get("again"):
        return False
    if x.get("deezer_id") and str(x["deezer_id"]) == str(y.get("deezer_id") or ""):
        return True
    if not x.get("artists") or not y.get("artists"):
        return False
    dx, dy = x.get("duration_ms") or 0, y.get("duration_ms") or 0
    return (_title_key(x["title"]), name_key(x["artists"][0])) == (_title_key(y["title"]), name_key(y["artists"][0])) \
        and (not dx or not dy or abs(dx - dy) <= NEAR_MS)


def _waiting(s: Session, it: IngestItem) -> list[IngestItem]:
    """Other offers for the same song, the best first."""
    rows = s.scalars(select(IngestItem).where(IngestItem.user_id == it.user_id, IngestItem.status == "review",
                                              IngestItem.origin.in_(ASKED), IngestItem.id != it.id)
                     .order_by(IngestItem.created_at.desc()))
    return sorted((o for o in rows if _same(it, o)), key=lambda o: -(o.score or 0))


def _drop(app: App, s: Session, it: IngestItem) -> None:
    shutil.rmtree(app.cfg.staging_dir / it.id, ignore_errors=True)
    s.delete(it)


def _take(app: App, new: IngestItem, old: IngestItem) -> bool:
    """The old offer lives on in the new request's row (the search page and the playlist know that one)."""
    path = Path(old.staged_path) if old.staged_path else None
    was, now = app.cfg.staging_dir / old.id, app.cfg.staging_dir / new.id
    if path is None or not path.exists() or not path.is_relative_to(was):
        return False
    shutil.rmtree(now, ignore_errors=True)
    shutil.move(was, now)
    new.staged_path = str(now / path.relative_to(was))
    new.canon_json, new.candidate_json = copy.deepcopy(old.canon_json), copy.deepcopy(old.candidate_json)
    new.score, new.reasons_json, new.status, new.error = old.score, old.reasons_json, "review", None
    return True


def settle(app: App, item_id: str) -> None:
    """The search of `item_id` is over: what waited for the same song goes, one offer at most is left."""
    with app.db.session() as s:
        new = s.get(IngestItem, item_id)
        if new is None or new.origin not in ASKED or new.status not in ("done", "review", "not_found", "failed"):
            return
        x = Canon.from_json(copy.deepcopy(new.canon_json)) if new.canon_json else None
        if new.status == "review" and x and not x.extra.get("direct") and key(new.candidate_json or {}) in refused(s, x):
            new.status = "rejected"  # refused while this search ran
            return
        olds = _waiting(s, new)
        if not olds:
            return
        extra = {k: v for o in [*reversed(olds), new] for k, v in ((o.canon_json or {}).get("extra") or {}).items() if k in KEEP}
        if new.status != "done":
            best, mine = olds[0], new.candidate_json or {}
            why = [r for r in new.reasons_json or [] if "попробуй позже" in r][:1]
            if new.status == "review" and any(key(mine) == key(o.candidate_json or {}) for o in olds):
                note = "same"
            elif new.status == "review" and (new.score or 0) >= (best.score or 0):
                note = "other"
            else:
                note = "none" if _take(app, new, best) else None
            if note:
                new.candidate_json = {**(new.candidate_json or {}), "again": {"at": now_ms(), "found": note, "why": why[0] if why else None}}
        if new.canon_json and extra:
            canon = copy.deepcopy(new.canon_json)
            canon["extra"] = {**(canon.get("extra") or {}), **extra}
            new.canon_json = canon
        for o in olds:
            _drop(app, s, o)


def tidy(app: App) -> None:
    """At start: offers doubled before 2026-12-22 become one, files of refused ones go («Вернуть» lasts till then)."""
    with app.db.session() as s:
        for it in s.scalars(select(IngestItem).where(IngestItem.status == "rejected", IngestItem.staged_path.is_not(None))):
            shutil.rmtree(app.cfg.staging_dir / it.id, ignore_errors=True)
            it.staged_path = None
        left = list(s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.status == "review",
                                                       IngestItem.origin.in_(ASKED)).order_by(IngestItem.created_at.desc())))
        left.sort(key=lambda o: (not (o.staged_path and Path(o.staged_path).exists()), -(o.score or 0)))
        while left:
            top = left.pop(0)
            for o in [o for o in left if _same(top, o)]:
                left.remove(o)
                _drop(app, s, o)
