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

    def _loop(self, lane: str = "main") -> None:
        wake, ing = (self.listen_wake, self.listen_ingest) if lane == "listen" else (self.wake, self.ingest)
        while True:
            item = self._take(lane)
            if item is None:
                wake.wait(30 if lane == "main" else 2)
                wake.clear()
                continue
            ing.run_item(item)
            self.publish({"type": "library_changed"})


__all__ = ["IngestWorker", "item_dict", "asdict"]
