"""Background filler of the «Поток» cache (SPEC §10). Lazy (feedback 2026-12-02): it only works while
«Поток» is in use — after /flow/next, for a few hours — never "just in case". Every device fills its own
cache (the cache is local; nothing of it syncs)."""

from __future__ import annotations

import logging
import threading
import time

from .. import memory
from ..context import App

log = logging.getLogger("hearth.recs")
TICK_S = 600
RETRY_S = (60, 180, 540)  # after a failed refill: 3 tries with a growing pause, then the normal tick
HUMAN_ERROR = "Не удалось подготовить новые треки. Попробуем ещё раз"
ACTIVE_S = 3 * 3600  # «Поток» counts as in use for 3 h after its last portion


class FlowService:
    def __init__(self, app: App, sync=None, kick_ingest=lambda: None):
        self.app = app
        self.sync = sync
        self.kick_ingest = kick_ingest
        self._wake = threading.Event()
        self.enabled = True
        self.last_error: str | None = None  # raw, for «Подробности» and the log
        self.failures = 0
        self.retry_at = 0.0  # monotonic time of the next automatic try (0: none planned)
        self.last_used = 0.0
        self.keep: set[str] = set()  # ids the player has queued: not evicted under it
        self.centre: dict[str, float] = {}  # the wave's current centre (artist -> share): the cache fills around it
        self.only: str | None = None  # «Только он»: fill with this artist's tracks only
        self.urgent = False  # nothing of `only` is here yet and the player waits for the first track
        self.seeded = False  # a wave «by» an artist / album / track: the cache is for what is close to it
        self.gone: set[str] = frozenset()  # of its own artists, those skipped out of it
        self.misfit: set[str] = frozenset()  # cached finds of another mood than the wave: they make room
        self.skip_skits = False  # the player leaves out skits: do not download them either
        self.listen: set[str] = set()  # tracks of an album heard in full (api/listen.py): not evicted under it

    def start(self) -> None:
        threading.Thread(target=self._loop, name="flow", daemon=True).start()

    def kick(self) -> None:
        self._wake.set()

    def retry(self) -> None:
        """«Повторить» / «Пополнить сейчас»: one try now, the automatic tries start over."""
        self.failures = 0
        self.used(seeded=self.seeded, gone=self.gone, misfit=self.misfit)

    def status(self) -> dict:
        if not self.last_error:
            return {"error": None, "error_detail": None, "retry_in": None}
        left = self.retry_at - time.monotonic() if self.retry_at else 0
        return {"error": HUMAN_ERROR, "error_detail": self.last_error, "retry_in": round(left) if left > 0 else None}

    def run_once(self) -> float:
        """One tick; returns how long to wait before the next one."""
        try:
            self.tick()
        except Exception as e:  # offline, Deezer down, a broken answer…
            self.last_error = f"{type(e).__name__}: {e}"
            self.failures += 1
            log.warning("flow cache (try %d): %s", self.failures, self.last_error, exc_info=self.failures == 1)
            if self.failures <= len(RETRY_S):
                wait = RETRY_S[self.failures - 1]
                self.retry_at = time.monotonic() + wait
                return wait
            self.retry_at = 0.0
            return TICK_S
        self.last_error = None
        self.failures = 0
        self.retry_at = 0.0
        return TICK_S

    def used(self, queued: list[str] | None = None, centre: dict[str, float] | None = None,
             only: str | None = None, skip_skits: bool | None = None, urgent: bool = False, seeded: bool = False,
             gone: set[str] = frozenset(), misfit: set[str] = frozenset()) -> None:
        """«Поток» asked for a portion: fill the cache from now on (and keep what is queued)."""
        self.last_used = time.monotonic()
        self.only = only
        self.urgent = urgent
        self.seeded = seeded
        self.gone = gone
        self.misfit = misfit
        if skip_skits is not None:
            self.skip_skits = skip_skits
        if queued is not None:
            self.keep = set(queued)
        if centre is not None:  # empty: a new wave, or everybody was skipped — nothing is to be fetched around the old one
            self.centre = centre
        self._wake.set()

    def should_fill(self) -> bool:
        return self.last_used > 0 and time.monotonic() - self.last_used < ACTIVE_S

    def tick(self) -> int:
        from . import cache, feats, sound
        from . import graph as G
        from .engine import (
            Graph,
            centre_ids,
            fill_buffer,
            load_taste,
            prune_not_only,
            prune_offtopic,
            stand_ins,
        )

        cache.enforce(self.app, self.keep | self.listen)
        if not self.enabled or not self.should_fill():
            return 0
        # how the tracks sound: only what is new since the last time, next to the rest (the first time ≈ 5 min for 1000 tracks)
        threading.Thread(target=sound.analyze, args=(self.app,), name="sound", daemon=True).start()
        g = Graph(self.app)
        with self.app.db.session() as s:
            taste = load_taste(s, self.app.user_id)
        urgent = self.urgent and self.only
        for a in list(self.centre) if self.seeded else ():  # a namesake's page: around those they sang with instead
            if inst := stand_ins(self.app, taste, a, g):
                w = self.centre.pop(a)
                self.centre = {**dict.fromkeys(inst, w), **self.centre}
                urgent = False
                self.only = None if self.only == a else self.only
        if urgent and self.seeded and self.centre:
            # their own first three tracks; then what is around them, while those are on their way
            if first := fill_buffer(self.app, graph=g, only=self.only, skip_skits=self.skip_skits, urgent=True):
                self.kick_ingest()
            urgent = False
            only = None
        else:
            first, only = 0, self.only
        if not urgent:
            G.update(self.app, taste, g)  # artist similarity: only the missing / stale artists (HTTP-cached)
            if not only:
                feats.update(self.app, g, centre_ids(self.app, self.centre, taste, g if self.seeded else None))  # who records with whom (≈ 20 s, once in two weeks)
        if self.centre and cache.room(self.app) < 3 and not only:
            prune_offtopic(self.app, self.centre, self.keep | self.listen | cache.in_player(self.app), *((8, True, self.misfit) if self.seeded else ()))
        elif only and cache.room(self.app) < 3:
            prune_not_only(self.app, only, self.keep | self.listen | cache.in_player(self.app))
        n = fill_buffer(self.app, graph=g, centre=self.centre, only=only, skip_skits=self.skip_skits, urgent=bool(urgent), seeded=self.seeded, without=self.gone)
        if n:
            self.kick_ingest()
        memory.soon()
        return first + n

    def _loop(self) -> None:
        self._wake.wait(30)  # let the app start first
        while True:
            self._wake.clear()
            self._wake.wait(self.run_once())
