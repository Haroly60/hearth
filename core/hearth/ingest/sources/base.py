"""Unified audio-source plugin interface (SPEC §6.3)."""

from __future__ import annotations

import re
from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from ..canon import Canon


@dataclass
class AudioCandidate:
    source: str  # youtube | soulseek | inbox
    id: str
    title: str
    artists: list[str]
    duration_ms: int
    url: str = ""
    ext: str = ""
    bitrate: int | None = None  # kbps
    lossless: bool = False
    sample_rate: int | None = None
    official: bool = False  # YouTube "- Topic" / YT Music song / label upload
    explicit: bool | None = None
    album: str | None = None
    description: str = ""
    extra: dict[str, Any] = field(default_factory=dict)

    def to_json(self) -> dict:
        return asdict(self)


class Source(ABC):
    name: str = "source"

    @abstractmethod
    def available(self) -> bool: ...

    @abstractmethod
    def search(self, canon: Canon, limit: int = 8) -> list[AudioCandidate]: ...

    @abstractmethod
    def download(self, cand: AudioCandidate, dest: Path) -> Path:
        """Fetch the file into `dest` (a directory) without re-encoding; return the file path."""


_NET = re.compile(r"timed? ?out|handshake|name resolution|getaddrinfo|unreachable|connection (?:reset|refused|aborted)"
                  r"|TransportError|ConnectError|RemoteProtocolError|ReadError|IncompleteRead"
                  r"|remote end closed|got error: |bytes read, .{1,20} more expected|UNEXPECTED_EOF|EOF occurred", re.I)


def is_net_error(e: object) -> bool:
    """The connection failed, not the track («DRM protected», «video unavailable»)."""
    s = e if isinstance(e, str) else repr(e)
    return bool(_NET.search(s)) and not re.search(r"HTTP Error 4(?!08|29)\d\d", s)
