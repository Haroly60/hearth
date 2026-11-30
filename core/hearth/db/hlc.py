"""Hybrid Logical Clock.

Encoded as a fixed-width string so lexicographic order == causal/time order:
    "{wall_ms:015d}.{counter:06d}.{device_id}"
The device id breaks ties deterministically between devices.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass


@dataclass(frozen=True, order=True)
class HLCStamp:
    wall_ms: int
    counter: int
    device: str

    def encode(self) -> str:
        return f"{self.wall_ms:015d}.{self.counter:06d}.{self.device}"

    @staticmethod
    def decode(s: str) -> HLCStamp:
        wall, counter, device = s.split(".", 2)
        return HLCStamp(int(wall), int(counter), device)


class HLC:
    def __init__(self, device: str, last: str | None = None, clock=lambda: time.time_ns() // 1_000_000):
        self.device = device
        self._clock = clock
        self._lock = threading.Lock()
        if last:
            st = HLCStamp.decode(last)
            self._wall, self._counter = st.wall_ms, st.counter
        else:
            self._wall, self._counter = 0, 0

    def now(self) -> str:
        """Stamp for a local event."""
        with self._lock:
            pt = self._clock()
            if pt > self._wall:
                self._wall, self._counter = pt, 0
            else:
                self._counter += 1
            return HLCStamp(self._wall, self._counter, self.device).encode()

    def observe(self, remote: str) -> str:
        """Merge a remote stamp (on receiving ops), returns the new local stamp."""
        r = HLCStamp.decode(remote)
        with self._lock:
            pt = self._clock()
            wall = max(self._wall, r.wall_ms, pt)
            if wall == self._wall and wall == r.wall_ms:
                counter = max(self._counter, r.counter) + 1
            elif wall == self._wall:
                counter = self._counter + 1
            elif wall == r.wall_ms:
                counter = r.counter + 1
            else:
                counter = 0
            self._wall, self._counter = wall, counter
            return HLCStamp(wall, counter, self.device).encode()
