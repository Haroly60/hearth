"""Is this computer on battery, how busy is its CPU (no dependency: /proc, /sys, two Windows calls, pmset on a Mac)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path


def on_battery() -> bool:
    """False when unknown or when there is no battery."""
    try:
        if os.name == "nt":
            import ctypes

            class Status(ctypes.Structure):
                _fields_ = [("ac", ctypes.c_ubyte), ("flag", ctypes.c_ubyte), ("pct", ctypes.c_ubyte),
                            ("saver", ctypes.c_ubyte), ("life", ctypes.c_ulong), ("full", ctypes.c_ulong)]

            st = Status()
            return bool(ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(st))) and st.ac == 0
        if sys.platform == "darwin":
            r = subprocess.run(["/usr/bin/pmset", "-g", "batt"], capture_output=True, text=True, timeout=3)
            return "'Battery Power'" in r.stdout
        return _linux_battery(Path("/sys/class/power_supply"))
    except (OSError, AttributeError, subprocess.SubprocessError):
        return False


def _linux_battery(root: Path) -> bool:
    """The laptop's own battery discharging (a mouse's battery has scope=Device)."""
    for d in root.iterdir() if root.exists() else ():
        def read(name: str, d: Path = d) -> str:
            p = d / name
            return p.read_text(encoding="utf-8").strip() if p.exists() else ""
        if read("type") == "Battery" and read("scope") != "Device" and read("status") == "Discharging":
            return True
    return False


def _times() -> tuple[int, int] | None:
    """(idle, total) since boot."""
    try:
        if os.name == "nt":
            import ctypes

            idle, kern, user = ctypes.c_ulonglong(), ctypes.c_ulonglong(), ctypes.c_ulonglong()
            if not ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kern), ctypes.byref(user)):
                return None
            return idle.value, kern.value + user.value  # kernel time includes idle
        v = [int(x) for x in Path("/proc/stat").read_text(encoding="utf-8").split("\n", 1)[0].split()[1:9]]
        return v[3] + v[4], sum(v)
    except (OSError, AttributeError, ValueError, IndexError):
        return None


class Cpu:
    """Percent busy since the previous call (None at first / when unknown)."""

    def __init__(self):
        self._last = _times()

    def pct(self) -> float | None:
        prev, cur = self._last, _times()
        self._last = cur
        if prev is None or cur is None or cur[1] <= prev[1]:
            return None
        return 100 * (1 - (cur[0] - prev[0]) / (cur[1] - prev[1]))


class Sustained:
    """True after `hold` seconds above the limit, False again after `hold` seconds 10 points below it: a short
    spike neither stops the exchange nor does a short pause bring it back."""

    def __init__(self, hold: float = 30):
        self.hold, self.on, self._since = hold, False, None

    def step(self, value: float | None, limit: float, now: float) -> bool:
        if value is None:
            return self.on
        flips = value < limit - 10 if self.on else value >= limit
        if not flips:
            self._since = None
        elif self._since is None:
            self._since = now
        elif now - self._since >= self.hold:
            self.on, self._since = not self.on, None
        return self.on
