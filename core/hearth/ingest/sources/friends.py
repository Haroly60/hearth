"""Friends' devices as a source (hearth/friends.py). Silent when the exchange is off or nobody is online."""

from __future__ import annotations

from pathlib import Path

from ...context import App
from ..canon import Canon
from .base import AudioCandidate, Source

LISTEN_MAX_S, MAX_S = 12.0, 90.0


class Friends(Source):
    name = "friend"

    def __init__(self, app: App):
        self.app = app

    @property
    def svc(self):
        return getattr(self.app, "friends", None)

    def available(self) -> bool:
        return self.svc is not None and self.svc.active

    def search(self, canon: Canon, limit: int = 8) -> list[AudioCandidate]:
        if not canon.artists or not canon.duration_ms:
            return []
        out = []
        for did, who, x in self.svc.search(canon.title, canon.artists, canon.duration_ms):
            try:
                out.append(AudioCandidate(
                    source="friend", id=f"{did}:{x['sha']}", title=str(x["title"]), artists=[str(a) for a in x["artists"]],
                    duration_ms=int(x["duration_ms"]), ext=str(x["ext"]), bitrate=(x.get("bitrate") or 0) // 1000 or None,
                    lossless=bool(x.get("lossless")), sample_rate=x.get("sample_rate"), explicit=x.get("explicit"),
                    album=x.get("album"),
                    extra={"friend": did, "who": who, "sha": str(x["sha"]), "codec": str(x.get("codec") or ""),
                           "max_s": LISTEN_MAX_S if canon.extra.get("listen_dz") is not None else MAX_S}))
            except (KeyError, TypeError, ValueError):
                continue
        return out[:limit]

    def download(self, cand: AudioCandidate, dest: Path) -> Path:
        x = cand.extra
        return self.svc.download(x["friend"], x["sha"], cand.ext, dest, x["max_s"])


def good_enough(c: AudioCandidate) -> bool:
    """Not worse than what the internet search usually brings (YouTube's ~130–160 kbps opus / aac)."""
    return c.lossless or (c.bitrate or 0) >= (120 if c.extra.get("codec") in ("opus", "aac") else 192)
