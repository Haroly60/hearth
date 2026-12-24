"""The queue in Core (round 140): the same code as in the window (desktop/src/brain, player/store.ts, lib/flow.ts, listen.ts, upnext.ts),
one script run by QuickJS on a thread of its own. Python gives it what a page has: timers, requests to Core, a storage. The window on
the line (api/player.py) shows its state and makes the sound; without one nothing plays yet.

Not rewritten in Python on purpose: two thousand lines with their tests, and until this is proven both ways of living must behave the same."""

from __future__ import annotations

import asyncio
import json
import logging
import queue
import threading
from collections.abc import Awaitable, Callable
from pathlib import Path

from ..textio import read_json, write_json

log = logging.getLogger("hearth.player")
SAVE_S = 2.0
IDLE_S = 30.0

Fetch = Callable[[str, str, str | None], Awaitable[tuple[int, str]]]  # method, path, body -> status, text


def _at(storage: dict[str, str]) -> int:
    """When the queue was last saved there."""
    v = storage.get("hearth.queue.at", "")
    return int(v) if v.isdigit() else 0


class PlayerHost:
    def __init__(self, script: Path, store: Path, fetch: Fetch, loop: asyncio.AbstractEventLoop,
                 sound: Callable[..., object] | None = None) -> None:
        self.script, self.store, self.fetch, self.loop = script, store, fetch, loop
        self.inbox: queue.Queue = queue.Queue()
        # made on the first hello: sound(news, picture) -> player/sound.py; None: the window makes the sound
        self.make_sound = sound
        self.sound = None
        self.np: dict = {}  # what plays, for the desktop (desk.py)
        self.desk = None
        self.on_window: Callable[[bool], None] | None = None
        self.out: Callable[[str], None] | None = None  # the window on the line
        self.kept: dict[str, str] = {}
        self.dirty = False
        self.thread: threading.Thread | None = None
        self.failed = False
        self._tasks: set = set()

    def hello(self, core: str, storage: dict[str, str], out: Callable[[str], None]) -> None:
        """A window has come. The first one starts the queue: with its own copy, the freshest of the two."""
        self.out = out
        log.info("a window has come")
        if self.thread is None:
            theirs, ours = {k: v for k, v in storage.items() if isinstance(v, str)}, self._load()
            # the music may have gone on without a window, whose copy is then the older one
            self.kept = {**ours, **theirs} if _at(theirs) >= _at(ours) else {**theirs, **ours}
            if self.make_sound:
                self.sound = self.make_sound(self._news, self._frame)
            self.thread = threading.Thread(target=self._run, args=(core,), name="player", daemon=True)
            self.thread.start()
        if self.sound:
            out(json.dumps({"t": "sound", "lat": self.sound.lat, "st": self.sound.st}))  # first: the window builds itself accordingly
        for k, v in dict(self.kept).items():  # its copy is as new as ours
            out(json.dumps({"t": "ls", "k": k, "v": v}, ensure_ascii=False))
        self.inbox.put(("message", '{"t":"hello"}'))
        if self.on_window:
            self.on_window(True)

    def command(self, cmd: dict) -> None:
        """A media key, the menu of the tray."""
        self.inbox.put(("message", json.dumps({"t": "cmd", "cmd": cmd})))

    @property
    def playing(self) -> bool:
        return bool(self.np.get("playing"))

    def _news(self, m: dict) -> None:
        text = json.dumps(m, ensure_ascii=False)
        self.inbox.put(("message", text))
        if self.out:
            self.out(json.dumps({"t": "heard", "st": m["st"], "lat": self.sound.lat if self.sound else 0}))

    def _frame(self, bins: str) -> None:
        if self.out:
            self.out('{"t":"viz","v":"' + bins + '"}')

    def message(self, text: str) -> None:
        if self.sound and text.startswith('{"t":"viz"'):
            return self.sound.viz(json.loads(text).get("on") is True)
        self.inbox.put(("message", text))

    def gone(self, out: Callable[[str], None]) -> None:
        if self.out == out:
            self.out = None
            log.info("the window has gone, sound: %s", self.sound.real() if self.sound else None)
            if self.sound:
                self.sound.viz(False)
            if self.on_window:
                self.on_window(False)
            self.inbox.put(("message", '{"t":"gone"}'))

    def close(self) -> None:
        if self.thread and self.thread.is_alive():
            self.inbox.put(("close", ""))
            self.thread.join(3)
        if self.sound:
            self.sound.close()

    # ---- the thread

    def _load(self) -> dict[str, str]:
        try:
            d = read_json(self.store)
            return {k: v for k, v in d.items() if isinstance(v, str)} if isinstance(d, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save(self) -> None:
        if self.dirty:
            self.dirty = False
            write_json(self.store, self.kept)

    def _run(self, core: str) -> None:
        try:
            self._loop(core)
        except Exception:
            self.failed = True
            log.exception("the queue has stopped")
            if self.out:
                self.out("")  # the line is closed: the window says so and starts over

    def _loop(self, core: str) -> None:
        import quickjs  # its context lives and dies on this thread

        js = quickjs.Context()
        js.set_max_stack_size(1024 * 1024)

        def send(m: str) -> None:
            if self.sound and m.startswith('{"t":"engine"'):
                return self.sound.order(json.loads(m))
            if m.startswith('{"t":"np"'):
                self.np = json.loads(m)["np"]
                if self.desk:
                    self.desk.update(self.np)
                return
            if self.out:
                self.out(m)

        def keep(k: str, v: str) -> None:
            self.kept[k] = v
            self.dirty = True
            send(json.dumps({"t": "ls", "k": k, "v": v}, ensure_ascii=False))

        def fetch(rid: int, method: str, path: str, body: str | None, limit_ms: int) -> None:
            async def go() -> None:
                try:
                    status, text = await asyncio.wait_for(self.fetch(method, path, body), limit_ms / 1000 if limit_ms else None)
                except TimeoutError:
                    status, text = -1, "timeout"
                except Exception as e:  # noqa: BLE001 — as a network error in a page
                    status, text = 0, f"{type(e).__name__}: {e}"
                self.inbox.put(("fetched", (rid, status, text)))

            def start() -> None:
                t = self.loop.create_task(go())
                self._tasks.add(t)
                t.add_done_callback(self._tasks.discard)
            self.loop.call_soon_threadsafe(start)

        js.add_callable("__py_send", send)
        js.add_callable("__py_store", keep)
        js.add_callable("__py_fetch", fetch)
        js.add_callable("__py_log", lambda level, text: log.log({"error": 40, "warn": 30}.get(level, 10), "%s", text))
        js.set("__py_boot", json.dumps({"core": core, "storage": self.kept, "sound": bool(self.sound)}, ensure_ascii=False))
        js.eval(self.script.read_text(encoding="utf-8"))
        side = js.get("__hearth")
        tick, message, fetched, closed = (js.eval(f"__hearth.{k}") for k in ("tick", "message", "fetched", "closed"))
        del side

        def settle() -> None:
            while js.execute_pending_job():
                pass

        settle()
        saved = self.loop.time()
        while True:
            wait = tick()
            settle()
            now = self.loop.time()
            if now - saved >= SAVE_S:
                self._save()
                saved = now
            timeout = IDLE_S if wait < 0 else min(IDLE_S, wait / 1000)
            if self.dirty:
                timeout = min(timeout, SAVE_S)
            try:
                what, x = self.inbox.get(timeout=max(0.0, timeout)) if timeout > 0 else self.inbox.get_nowait()
            except queue.Empty:
                continue
            if what == "close":
                closed()
                settle()
                self._save()
                return
            try:
                if what == "message":
                    message(x)
                else:
                    fetched(*x)
            except quickjs.JSException as e:
                log.error("%s: %s", what, e)
            settle()
