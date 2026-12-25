"""Processes queued ingest items one request at a time (external rate limits, polite to sources) — plus a lane for
the track the player is waiting for («Слушать целиком»): it does not wait for an album download in progress.

The newest request goes first (owner 2026-12-06: an album search took too long, the user turned on something else —
that is what they want now). Two threads serve the requests, «main» and «front»: the second one only starts something
newer than what runs, so a new request starts at once; the older search stops at its next step (`give_way`) and goes
on from there when the newer ones are done — nothing is downloaded twice."""

from __future__ import annotations

import threading
import time
from dataclasses import asdict, dataclass

from sqlalchemy import literal_column, select

from ..context import App
from ..db.models import IngestItem
from ..db.ops import now_ms
from ..memory import tidy
from . import offers
from .pipeline import STAGE, Ingest

UNFINISHED = ("queued", "resolving", "searching", "downloading")
IDLE_MS = 20_000  # nothing to do for this long: the memory of the last searches goes back to the system
PLAYER_MS = 8000  # the player asks every 0.7 s while it waits; silent for longer = it no longer waits


def item_dict(it: IngestItem) -> dict:
    return {c.key: getattr(it, c.key) for c in IngestItem.__table__.columns}



def log(line: str) -> None:
    """A line for app.log that never raises (Windows 2026-12-06: the pipe was cp1251, «Ö/GOAT SYSTEM» in a line
    killed the listen lane and made /listen/prepare answer 500 — the album «Маленький ярче» never started)."""
    try:
        print(line, flush=True)
    except Exception:
        try:
            print(line.encode("ascii", "backslashreplace").decode("ascii"), flush=True)
        except Exception:
            pass


@dataclass
class Active:
    group: str  # main | listen
    asked: int
    covered: bool = False  # its thread runs a newer item on top of it: it cannot go on until that one is done


class IngestWorker:
    def __init__(self, app: App, publish=lambda ev: None):
        self.app = app
        self.publish = publish
        on_update = lambda it: publish({"type": "ingest", "item": item_dict(it)})  # noqa: E731
        self.ingest = Ingest(app, on_update=on_update)
        # owner 2026-12-05: a track turned on (from search → its album) while an album downloads must start at once,
        # not after the album track being fetched (with the version check that can be minutes)
        self.listen_ingest = Ingest(app, on_update=on_update)
        self.front_ingest = Ingest(app, on_update=on_update)
        for ing, group in ((self.ingest, "main"), (self.front_ingest, "main"), (self.listen_ingest, "listen")):
            self._hook(ing, group)
        self.wakes = {lane: threading.Event() for lane in ("main", "front", "listen")}
        self.active: dict[str, Active] = {}  # claimed and not finished, held ones too; changed under _claim
        self._player: tuple[str, int, int] | None = None  # item the player waits for, asked at, last heard of
        self._claim = threading.Lock()
        # what each lane runs now: lane -> (item id, origin, title, since ms) — for the player («в очереди: жду …»)
        # and for the rescue below
        self.busy: dict[str, tuple[str, str, str, int]] = {}
        self._helper: threading.Thread | None = None
        self._asked: dict[str, int] = {}  # queued listen item -> when the player first waited for it

    def start(self) -> None:
        offers.tidy(self.app)
        # items interrupted by a restart go back to the queue
        with self.app.db.session() as s:
            for it in s.scalars(select(IngestItem).where(IngestItem.status.in_(("resolving", "searching", "downloading")))):
                it.status = "queued"
        for lane in self.wakes:
            threading.Thread(target=self._loop, args=(lane,), daemon=True, name=f"ingest-{lane}").start()

    def kick(self) -> None:
        for w in self.wakes.values():
            w.set()

    def _hook(self, ing: Ingest, group: str) -> Ingest:
        ing.give_way = lambda i, item: self.give_way(group, i, item)
        return ing

    # ---- the newest request first ------------------------------------------------------------------
    def player_waits(self, item_id: str | None, asked_at: int | None) -> None:
        """/listen/prepare: the player is silent until this item is done (None: it does not wait)."""
        now = now_ms()
        self._player = (item_id, min(asked_at, now), now) if item_id and asked_at else None

    def _awaited(self) -> tuple[str, int] | None:
        """The item the player waits for, while something can still be done for it, and when it was asked for."""
        p = self._player
        if p is None or now_ms() - p[2] > PLAYER_MS:
            return None
        a = self.active.get(p[0])
        if a is not None and a.covered:  # waits for the item above it: holding that one would stop both
            return None
        with self.app.db.session() as s:
            it = s.get(IngestItem, p[0])
            return (p[0], p[1]) if it is not None and it.status in UNFINISHED else None

    def _take_over(self, group: str, item: str) -> str | None:
        """What the thread of this running item should do before it, claimed."""
        if group == "main":
            return self._take("main", newer_than=self.active[item].asked)
        with self._claim:
            w = self._awaited()
            if w is None or w[0] in self.active:
                return None
            self._mark(w[0], group)
            return w[0]

    def _held(self, group: str, item: str) -> bool:
        mine, w = self.active[item], self._awaited()
        if w is not None and w[0] != item and (group == "listen" or w[1] > mine.asked):
            return True
        return group == "main" and any(a.group == "main" and not a.covered and a.asked > mine.asked
                                       for a in list(self.active.values()))

    def give_way(self, group: str, ing: Ingest, item: str) -> None:
        """Called between the steps of a search: returns when nothing newer is wanted. Never waits for an older one,
        and what the player waits for is never held, so the waits cannot form a circle."""
        mine = self.active.get(item)
        if mine is None:
            return
        before = None
        try:
            while True:
                w = self._awaited()
                if w is not None and w[0] == item:
                    return
                nxt = self._take_over(group, item)
                if nxt is None and not self._held(group, item):
                    return
                if before is None:
                    with self.app.db.session() as s:
                        before = (s.get(IngestItem, item).status, STAGE.get(item))
                    ing._set(item, status="queued")  # shown as «в очереди»; `active` keeps it from being taken again
                    STAGE.pop(item, None)
                if nxt is None:
                    time.sleep(0.3)
                    continue
                mine.covered = True
                try:
                    lane = next((k for k, b in list(self.busy.items()) if b[0] == item), group)
                    self._run(lane, self._hook(Ingest(self.app, on_update=ing.on_update), group), nxt)
                finally:
                    mine.covered = False
        finally:
            if before is not None:
                ing._set(item, status=before[0])
                if before[1]:
                    STAGE[item] = before[1]

    def _mark(self, iid: str, group: str) -> None:
        with self.app.db.session() as s:
            it = s.get(IngestItem, iid)
            it.status = "resolving"
            self.active[iid] = Active(group, it.asked_at)

    def _take(self, lane: str, newer_than: int | None = None) -> str | None:
        """The next item of a lane, marked as taken (the other lane must not run it too)."""
        group = "listen" if lane == "listen" else "main"
        with self._claim:
            iid = self._next(group)
            if iid is None:
                return None
            if group == "main":
                with self.app.db.session() as s:
                    asked = s.get(IngestItem, iid).asked_at
                if newer_than is not None and asked <= newer_than:
                    return None
                # beside a running item only a newer one; nothing older starts while the player waits
                if any(a.group == "main" and a.asked >= asked for a in self.active.values()):
                    return None
                w = self._awaited()
                if w is not None and w[0] != iid and w[1] > asked:
                    return None
            self._mark(iid, group)
            return iid

    def _next(self, lane: str | None = None) -> str | None:
        """lane «listen»: only the track the player waits for; «main»: the rest; None: both, in order."""
        taken = list(self.active)
        with self.app.db.session() as s:
            # the album track being heard («Слушать целиком») first — the newest asked for, the player waits for it
            # (api/listen._first stamps it); then what the user asked for, the newest request first; «Поток» buffer fills in the background;
            # version checks of songs already imported (origin «verify») last, unless the user asked for this one
            # (only while the player still asks — every 2 s; an abandoned album's tracks wait like the rest)
            fresh = (IngestItem.origin == "listen") & (IngestItem.created_at >= now_ms() - 120_000)
            listen = s.scalar(select(IngestItem.id).where(IngestItem.status == "queued", fresh, IngestItem.id.not_in(taken))
                              .order_by(IngestItem.created_at.desc()).limit(1))
            if lane == "listen" and listen is None:  # free: a censorship re-check of a track being heard
                return s.scalar(select(IngestItem.id).where(IngestItem.status == "queued", IngestItem.origin == "verify",
                                                            IngestItem.id.not_in(taken),
                                                            IngestItem.created_at >= now_ms() - 30 * 60_000,
                                                            IngestItem.canon_json["extra"]["listen_recheck"].as_boolean())
                                .order_by(IngestItem.created_at.desc()).limit(1))
            if lane == "listen" or listen is not None and lane is None:
                return listen
            q = select(IngestItem.id).where(IngestItem.status == "queued", IngestItem.id.not_in(taken))
            if lane == "main":  # those are the listen lane's
                q = q.where(~fresh)
            return s.scalar(q.order_by((IngestItem.origin == "verify") & (IngestItem.asked_at == 0), IngestItem.origin == "flow",
                                       IngestItem.asked_at.desc(), IngestItem.created_at,
                                       literal_column("ingest_items.rowid")).limit(1))

    def _run(self, lane: str, ing: Ingest, item: str) -> None:
        with self.app.db.session() as s:
            it = s.get(IngestItem, item)
            origin, title = (it.origin, it.query) if it else ("?", "?")
        outer = self.busy.get(lane)  # an older item of this lane, held meanwhile
        self.busy[lane] = (item, origin, title, now_ms())
        # one line per item in app.log (2026-12-06, Windows: a listen track waited forever and the log said nothing)
        t0 = now_ms()
        try:
            log(f"ingest[{lane}] start {origin} «{title}»")
            done = ing.run_item(item)
            log(f"ingest[{lane}] {done.status} {origin} «{title}» {(now_ms() - t0) / 1000:.1f}s")
            if done.status == "done" and done.track_id:
                from ..library.credits import soon

                soon(self.app, done.track_id, lambda: self.publish({"type": "library_changed"}))
        except Exception as e:  # never kill the lane's thread
            log(f"ingest[{lane}] crashed {origin} «{title}»: {e!r}")
        finally:
            if outer is None:
                self.busy.pop(lane, None)
            else:
                self.busy[lane] = outer
            with self._claim:
                self.active.pop(item, None)
            self.kick()  # what stood behind it may start
        self.publish({"type": "library_changed"})

    def _loop(self, lane: str = "main") -> None:
        wake = self.wakes[lane]
        ing = {"main": self.ingest, "front": self.front_ingest, "listen": self.listen_ingest}[lane]
        worked = 0  # when this lane last finished something, until the memory is given back
        while True:
            item = self._take(lane)
            if item is None:
                if worked and now_ms() - worked > IDLE_MS and not self.active:
                    worked = 0
                    tidy()
                p = self._player
                wake.wait(2 if lane == "listen" or p and now_ms() - p[2] < PLAYER_MS else 30)
                wake.clear()
                continue
            self._run(lane, ing, item)
            worked = now_ms()

    def rescue(self, item_id: str) -> None:
        """The player waits for this queued track while the listen lane is busy with something else (a censorship
        re-check, another album's track, a stuck download): it runs at once in a helper thread of its own (one)."""
        cur = self.busy.get("listen")
        first = self._asked.setdefault(item_id, now_ms())
        if cur is None:
            # the lane is free and still has not taken it (it wakes every 2 s): something is wrong — after 6 s, help
            if now_ms() - first < 6000:
                return
        elif cur[0] == item_id or now_ms() - cur[3] < 3000:
            return
        if self._helper is not None and self._helper.is_alive():
            return
        with self._claim, self.app.db.session() as s:
            it = s.get(IngestItem, item_id)
            if it is None or it.status != "queued" or item_id in self.active:
                return
            it.status = "resolving"
            title = it.query
            self.active[item_id] = Active("listen", it.asked_at)
        why = f"busy with {cur[1]} «{cur[2]}» for {(now_ms() - cur[3]) // 1000}s" if cur else "idle but did not take it"
        log(f"ingest[listen] {why}: helper takes «{title}»")
        ing = self._hook(Ingest(self.app, on_update=self.ingest.on_update), "listen")
        self._helper = threading.Thread(target=self._run, args=("helper", ing, item_id), daemon=True, name="ingest-helper")
        self._helper.start()

    def waiting_on(self) -> str | None:
        """What the listen lane does now, for a queued track («жду: …»)."""
        cur = self.busy.get("listen")
        if cur is None:
            return None
        what = {"verify": "проверку цензуры", "listen": "другой трек", "flow": "«Поток»"}.get(cur[1], "задачу")
        return f"жду {what} «{cur[2][:40]}», {(now_ms() - cur[3]) // 1000} с"


__all__ = ["IngestWorker", "item_dict", "asdict"]
