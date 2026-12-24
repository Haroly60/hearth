"""Memory given back after heavy work (2026-12-24: Core held 350 MB for hours after a few finds of «Поток», 100 without them).

Checking a download against its rivals decodes files into big arrays. Python frees them, glibc keeps the pages; and the last
16 files stay in the comparison's cache though nothing will ask for them again."""

from __future__ import annotations

import ctypes
import gc
import sys


def tidy() -> None:
    """Call when a queue has run dry, not between its items: the caches are for the files of one search."""
    for name, cache in (("hearth.ingest.wordcheck", "_CACHE"), ("hearth.ingest.audiocheck", "_ENV_CACHE")):
        if (m := sys.modules.get(name)) is not None:
            getattr(m, cache).clear()
    give_back()


def give_back() -> None:
    """Freed pages back to the system; safe at any time."""
    gc.collect()
    if sys.platform == "linux":
        try:
            ctypes.CDLL(None).malloc_trim(0)
        except (OSError, AttributeError):  # not glibc
            pass
