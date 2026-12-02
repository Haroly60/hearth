"""Background filler of the «Поток» cache (SPEC §10). Lazy (feedback 2026-12-02): it only works while
«Поток» is in use — after /flow/next, for a few hours — never "just in case". Every device fills its own
cache (the cache is local; nothing of it syncs)."""

from __future__ import annotations

import logging
import threading
import time

from ..context import App

log = logging.getLogger("hearth.recs")
TICK_S = 600
ACTIVE_S = 3 * 3600  # «Поток» counts as in use for 3 h after its last portion


class FlowService:
    def __init__(self, app: App, sync=None, kick_ingest=lambda: None):
        self.app = app
        self.sync = sync
        self.kick_ingest = kick_ingest
        self._wake = threading.Event()
        self.enabled = True
        self.last_error: str | None = None
        self.last_used = 0.0
        self.keep: set[str] = set()  # ids the player has queued: not evicted under it

    def start(self) -> None:
        threading.Thread(target=self._loop, name="flow", daemon=True).start()

    def kick(self) -> None:
        self._wake.set()

    def used(self, queued: list[str] | None = None) -> None:
        """«Поток» asked for a portion: fill the cache from now on (and keep what is queued)."""
        self.last_used = time.monotonic()
        if queued is not None:
            self.keep = set(queued)
        self._wake.set()

    def should_fill(self) -> bool:
        return self.last_used > 0 and time.monotonic() - self.last_used < ACTIVE_S

    def tick(self) -> int:
        from . import cache
        from .engine import fill_buffer

        cache.enforce(self.app, self.keep)
        if not self.enabled or not self.should_fill():
            return 0
        n = fill_buffer(self.app)
        if n:
            self.kick_ingest()
        return n

    def _loop(self) -> None:
        self._wake.wait(30)  # let the app start first
        while True:
            self._wake.clear()
            try:
                self.tick()
                self.last_error = None
            except Exception as e:  # offline, Deezer down…: try again next tick
                self.last_error = f"{type(e).__name__}: {e}"
                log.warning("flow cache: %s", self.last_error)
            self._wake.wait(TICK_S)
