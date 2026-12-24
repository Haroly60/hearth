"""The player on the desktop without its window (round 142): media keys, the system's player panel, an icon in the tray. Electron did this
while it was the player; with the window closed there is no Electron. Linux: MPRIS (always, also with a window), StatusNotifierItem;
Windows: a tray icon and the media keys, only while there is no window (with one Chromium shows the song to the system)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable

log = logging.getLogger("hearth.desk")
OURS = ("HEARTH_UI_KEY", "HEARTH_PLAYER_JS", "HEARTH_BIN", "HEARTH_AUDIO", "HEARTH_OPEN", "HEARTH_KEEPER", "HEARTH_APP_VERSION",
        "MALLOC_ARENA_MAX", "MALLOC_MMAP_THRESHOLD_", "MALLOC_TRIM_THRESHOLD_")


def open_window() -> None:
    """Starts Hearth again: it finds this Core and shows what plays. HEARTH_OPEN: how Electron itself was started."""
    try:
        how = json.loads(os.environ.get("HEARTH_OPEN") or "{}")
        env = {k: v for k, v in os.environ.items() if k not in OURS}
        # the frozen Core runs with its own libraries: they are not for the others
        if (was := env.pop("LD_LIBRARY_PATH_ORIG", None)) is not None:
            env["LD_LIBRARY_PATH"] = was
        elif getattr(sys, "frozen", False):
            env.pop("LD_LIBRARY_PATH", None)
        subprocess.Popen(how["cmd"], cwd=how.get("cwd"), env=env, start_new_session=True, stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, KeyError, ValueError) as e:
        log.error("Hearth does not open: %r", e)


class Desk:
    """`command`: {"type": "toggle" | "next" | …, "value"} for the queue; `leave`: «Выйти»."""

    def __init__(self, command: Callable[[dict], None], leave: Callable[[], None]) -> None:
        self.command, self.leave = command, leave
        self.np: dict = {}
        self.at = time.monotonic()

    def update(self, np: dict) -> None:
        self.np, self.at = np, time.monotonic()

    def tray(self, on: bool) -> None: ...
    def has_tray(self) -> bool:
        return False

    def keys(self, on: bool) -> None:
        """Ctrl+Alt+← / → / Space over any program."""

    def taken(self) -> list[str] | None:
        """The ones another program holds; None: the system gives no such keys (Wayland: they are set in the compositor)."""
        return None

    def close(self) -> None: ...

    def position_ms(self) -> float:
        return self.np.get("positionMs", 0) + ((time.monotonic() - self.at) * 1000 if self.np.get("playing") else 0)

    def line(self) -> str:
        return " — ".join(x for x in (self.np.get("title"), ", ".join(self.np.get("artists") or [])) if x) or "Hearth"

    def menu(self) -> list[tuple[int, str]]:
        return [(1, self.line()), (0, ""), (2, "Открыть Hearth"), (3, "Пауза" if self.np.get("playing") else "Играть"),
                (4, "Следующий трек"), (0, ""), (5, "Выйти")]

    def pressed(self, item: int) -> None:
        if item in (1, 2):
            open_window()
        elif item == 3:
            self.command({"type": "toggle"})
        elif item == 4:
            self.command({"type": "next"})
        elif item == 5:
            self.leave()


def make(command: Callable[[dict], None], leave: Callable[[], None], loop: asyncio.AbstractEventLoop) -> Desk | None:
    try:
        if sys.platform == "linux":
            from .desk_linux import LinuxDesk

            return LinuxDesk(command, leave, loop)
        if sys.platform == "win32":
            from .desk_windows import WindowsDesk

            return WindowsDesk(command, leave)
    except Exception as e:  # no session bus…: the music plays all the same
        log.warning("no player on the desktop: %r", e)
    return None


class Quiet:
    """No window and nothing plays: after a while Core goes too, the queue is saved. Only the one Electron has started."""

    AFTER_S = 15 * 60

    def __init__(self, window: Callable[[], bool], playing: Callable[[], bool], leave: Callable[[], None], step: float = 20) -> None:
        self.window, self.playing, self.leave, self.step = window, playing, leave, step
        threading.Thread(target=self._run, name="quiet", daemon=True).start()

    def _run(self) -> None:
        since = time.monotonic()
        while True:
            time.sleep(self.step)
            if self.window() or self.playing():
                since = time.monotonic()
            elif time.monotonic() - since > self.AFTER_S:
                log.info("no window and silence: leaving")
                return self.leave()
