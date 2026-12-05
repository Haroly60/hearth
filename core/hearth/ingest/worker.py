"""Processes queued ingest items one at a time (external rate limits, polite to sources)."""

from __future__ import annotations

import threading
from dataclasses import asdict

from sqlalchemy import select

from ..context import App
from ..db.models import IngestItem
from .pipeline import Ingest


def item_dict(it: IngestItem) -> dict:
    return {c.key: getattr(it, c.key) for c in IngestItem.__table__.columns}


class IngestWorker:
    def __init__(self, app: App, publish=lambda ev: None):
        self.app = app
        self.publish = publish
        self.wake = threading.Event()
        self.ingest = Ingest(app, on_update=lambda it: publish({"type": "ingest", "item": item_dict(it)}))
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        # items interrupted by a restart go back to the queue
        with self.app.db.session() as s:
            for it in s.scalars(select(IngestItem).where(IngestItem.status.in_(("resolving", "searching", "downloading")))):
                it.status = "queued"
        self._thread = threading.Thread(target=self._loop, daemon=True, name="ingest")
        self._thread.start()

    def kick(self) -> None:
        self.wake.set()

    def _next(self) -> str | None:
        with self.app.db.session() as s:
            # what the user asked for first; «Поток» buffer fills in the background; version checks of songs
            # already imported (origin «verify») last
            return s.scalar(select(IngestItem.id).where(IngestItem.status == "queued")
                            .order_by(IngestItem.origin == "verify", IngestItem.origin == "flow",
                                      IngestItem.created_at).limit(1))

    def _loop(self) -> None:
        while True:
            item = self._next()
            if item is None:
                self.wake.wait(30)
                self.wake.clear()
                continue
            self.ingest.run_item(item)
            self.publish({"type": "library_changed"})


__all__ = ["IngestWorker", "item_dict", "asdict"]
