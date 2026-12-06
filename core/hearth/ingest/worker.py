"""Processes queued ingest items one at a time (external rate limits, polite to sources) — plus a second lane for
the track the player is waiting for («Слушать целиком»): it does not wait for an album download in progress."""

from __future__ import annotations

import threading
from dataclasses import asdict

from sqlalchemy import select

from ..context import App
from ..db.models import IngestItem
from ..db.ops import now_ms
from .pipeline import Ingest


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

class IngestWorker:
    def __init__(self, app: App, publish=lambda ev: None):
        self.app = app
        self.publish = publish
        self.wake = threading.Event()
        on_update = lambda it: publish({"type": "ingest", "item": item_dict(it)})  # noqa: E731
        self.ingest = Ingest(app, on_update=on_update)
        # owner 2026-12-05: a track turned on (from search → its album) while an album downloads must start at once,
        # not after the album track being fetched (with the version check that can be minutes)
        self.listen_ingest = Ingest(app, on_update=on_update)
        self.listen_wake = threading.Event()
        self._claim = threading.Lock()
        self._thread: threading.Thread | None = None
        # what each lane runs now: lane -> (item id, origin, title, since ms) — for the player («в очереди: жду …»)
        # and for the rescue below
        self.busy: dict[str, tuple[str, str, str, int]] = {}
        self._helper: threading.Thread | None = None
        self._asked: dict[str, int] = {}  # queued listen item -> when the player first waited for it

    def start(self) -> None:
        # items interrupted by a restart go back to the queue
        with self.app.db.session() as s:
            for it in s.scalars(select(IngestItem).where(IngestItem.status.in_(("resolving", "searching", "downloading")))):
                it.status = "queued"
        self._thread = threading.Thread(target=self._loop, daemon=True, name="ingest")
        self._thread.start()
        threading.Thread(target=self._loop, args=("listen",), daemon=True, name="ingest-listen").start()

    def kick(self) -> None:
        self.wake.set()
        self.listen_wake.set()

    def _take(self, lane: str) -> str | None:
        """The next item of a lane, marked as taken (the other lane must not run it too)."""
        with self._claim:
            iid = self._next(lane)
            if iid is not None:
                with self.app.db.session() as s:
                    s.get(IngestItem, iid).status = "resolving"
            return iid

    def _next(self, lane: str | None = None) -> str | None:
        """lane «listen»: only the track the player waits for; «main»: the rest; None: both, in order."""
        with self.app.db.session() as s:
            # the album track being heard («Слушать целиком») first — the newest asked for, the player waits for it
            # (api/listen._first stamps it); then what the user asked for; «Поток» buffer fills in the background;
            # version checks of songs already imported (origin «verify») last
            # (only while the player still asks — every 2 s; an abandoned album's tracks wait like the rest)
            fresh = (IngestItem.origin == "listen") & (IngestItem.created_at >= now_ms() - 120_000)
            listen = s.scalar(select(IngestItem.id).where(IngestItem.status == "queued", fresh)
                              .order_by(IngestItem.created_at.desc()).limit(1))
            if lane == "listen" and listen is None:  # free: a censorship re-check of a track being heard
                return s.scalar(select(IngestItem.id).where(IngestItem.status == "queued", IngestItem.origin == "verify",
                                                            IngestItem.created_at >= now_ms() - 30 * 60_000,
                                                            IngestItem.canon_json["extra"]["listen_recheck"].as_boolean())
                                .order_by(IngestItem.created_at.desc()).limit(1))
            if lane == "listen" or listen is not None and lane is None:
                return listen
            q = select(IngestItem.id).where(IngestItem.status == "queued")
            if lane == "main":  # those are the listen lane's
                q = q.where(~fresh)
            return s.scalar(q.order_by(IngestItem.origin == "verify", IngestItem.origin == "flow",
                                       IngestItem.created_at).limit(1))

    def _run(self, lane: str, ing: Ingest, item: str) -> None:
        with self.app.db.session() as s:
            it = s.get(IngestItem, item)
            origin, title = (it.origin, it.query) if it else ("?", "?")
        self.busy[lane] = (item, origin, title, now_ms())
        # one line per item in app.log (2026-12-06, Windows: a listen track waited forever and the log said nothing)
        t0 = now_ms()
        try:
            log(f"ingest[{lane}] start {origin} «{title}»")
            done = ing.run_item(item)
            log(f"ingest[{lane}] {done.status} {origin} «{title}» {(now_ms() - t0) / 1000:.1f}s")
        except Exception as e:  # never kill the lane's thread
            log(f"ingest[{lane}] crashed {origin} «{title}»: {e!r}")
        finally:
            self.busy.pop(lane, None)
        self.publish({"type": "library_changed"})

    def _loop(self, lane: str = "main") -> None:
        wake, ing = (self.listen_wake, self.listen_ingest) if lane == "listen" else (self.wake, self.ingest)
        while True:
            item = self._take(lane)
            if item is None:
                wake.wait(30 if lane == "main" else 2)
                wake.clear()
                continue
            self._run(lane, ing, item)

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
            if it is None or it.status != "queued":
                return
            it.status = "resolving"
            title = it.query
        why = f"busy with {cur[1]} «{cur[2]}» for {(now_ms() - cur[3]) // 1000}s" if cur else "idle but did not take it"
        log(f"ingest[listen] {why}: helper takes «{title}»")
        ing = Ingest(self.app, on_update=self.ingest.on_update)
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
