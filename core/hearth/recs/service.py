"""Background filler of the «Предпрослушивание» buffer (SPEC §10): the hub keeps ~50 new tracks ready;
a node does it itself only while it has no hub or the hub is offline."""

from __future__ import annotations

import logging
import threading

from ..context import App

log = logging.getLogger("hearth.recs")
TICK_S = 600


class FlowService:
    def __init__(self, app: App, sync=None, kick_ingest=lambda: None):
        self.app = app
        self.sync = sync
        self.kick_ingest = kick_ingest
        self._wake = threading.Event()
        self.enabled = True
        self.last_error: str | None = None

    def start(self) -> None:
        threading.Thread(target=self._loop, name="flow", daemon=True).start()

    def kick(self) -> None:
        self._wake.set()

    def should_fill(self) -> bool:
        if self.app.cfg.role == "hub":
            return True
        st = self.sync.status() if self.sync else {"hubs": []}
        return not st["hubs"] or not any(h.get("online") for h in st["hubs"])

    def tick(self) -> int:
        if not self.enabled or not self.should_fill():
            return 0
        from .engine import fill_buffer

        n = fill_buffer(self.app)
        if n:
            self.kick_ingest()
        return n

    def _loop(self) -> None:
        self._wake.wait(60)  # let the app start, sync say hello first
        while True:
            self._wake.clear()
            try:
                self.tick()
                self.last_error = None
            except Exception as e:  # offline, Deezer down…: try again next tick
                self.last_error = f"{type(e).__name__}: {e}"
                log.warning("flow buffer: %s", self.last_error)
            self._wake.wait(TICK_S)
