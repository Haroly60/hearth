"""«Входящие»: files put there by hand are candidates like any other source."""

from __future__ import annotations

import shutil
from pathlib import Path

from ...library.probe import AUDIO_EXTS, probe
from ...library.tags import read_tags
from ...metadata.normalize import artist_coverage, title_sim
from ..canon import Canon
from .base import AudioCandidate, Source


class Inbox(Source):
    name = "inbox"

    def __init__(self, folder: Path):
        self.folder = folder

    def available(self) -> bool:
        return self.folder.exists()

    def search(self, canon: Canon, limit: int = 8) -> list[AudioCandidate]:
        out = []
        for p in sorted(self.folder.rglob("*")):
            if p.suffix.lower() not in AUDIO_EXTS:
                continue
            t = read_tags(p)
            if title_sim(t.title, canon.title) < 0.7 or artist_coverage(canon.artists[:1], t.artists) < 1:
                continue
            try:
                info = probe(p)
            except Exception:
                continue
            out.append(AudioCandidate(
                source="inbox", id=str(p), title=t.title, artists=t.artists, duration_ms=info.duration_ms,
                ext=info.format, bitrate=(info.bitrate or 0) // 1000 or None, lossless=info.lossless,
                sample_rate=info.sample_rate, album=t.album, extra={"path": str(p), "isrc": t.isrc},
            ))
        return out[:limit]

    def download(self, cand: AudioCandidate, dest: Path) -> Path:
        dest.mkdir(parents=True, exist_ok=True)
        out = dest / Path(cand.extra["path"]).name
        shutil.copy2(cand.extra["path"], out)  # the original leaves «Входящие» only once imported
        return out
