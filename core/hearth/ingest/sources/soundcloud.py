"""SoundCloud via yt-dlp (2026-12-05): many artists upload their own (often uncensored) versions there.
Some re-uploads are censored too — the same originality checks apply as to every source. Audio is stored as
delivered (HLS AAC is remuxed, never re-encoded)."""

from __future__ import annotations

import re
from pathlib import Path

from ...library.probe import ffmpeg_dir
from ...library.tags import split_artists
from ...metadata.normalize import artist_sim
from ..canon import Canon
from .base import AudioCandidate, Source
from .youtube import _quiet_logger


class SoundCloud(Source):
    name = "soundcloud"

    def __init__(self, enabled: bool = True):
        self.enabled = enabled

    def available(self) -> bool:
        if not self.enabled:
            return False
        import importlib.util

        return importlib.util.find_spec("yt_dlp") is not None

    def _ydl(self, **opts):
        import yt_dlp

        loc = ffmpeg_dir()  # HLS fixups need ffmpeg; shortcuts may start us with a PATH yt-dlp does not search
        return yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "logger": _quiet_logger(),
                                 **({"ffmpeg_location": loc} if loc else {}), **opts})

    @staticmethod
    def _parse(e: dict, canon: Canon | None = None) -> AudioCandidate:
        uploader = e.get("uploader") or ""
        raw = e.get("title") or ""
        m = re.split(r"\s+[-–—]\s+", raw, maxsplit=1)
        if len(m) == 2:  # "Artist - Title"
            artists, title = split_artists(m[0]), m[1]
        else:
            artists, title = ([uploader] if uploader else []), raw
        # the artist's own account counts as official (a label / artist upload, not a fan re-upload)
        official = bool(canon and canon.artists and uploader and artist_sim(uploader, canon.artists[0]) >= 0.85)
        url = e.get("webpage_url") or e.get("url") or ""
        return AudioCandidate(
            source="soundcloud", id=str(e.get("id", "")), title=title, artists=[a for a in artists if a],
            duration_ms=int(float(e.get("duration") or 0) * 1000), url=url, official=official,
            description=(e.get("description") or "")[:500],
            # no «Artist - » in the title: the uploader stands in for the artist — a re-upload is not «another artist»
            extra={"uploader": uploader, "video_title": raw, "url": url, "artist_from_uploader": len(m) != 2,
                   "uploaded": e.get("timestamp")},  # unix s: an older upload of a re-sung edit is the original
        )

    def search(self, canon: Canon, limit: int = 8) -> list[AudioCandidate]:
        q = re.sub(r"\s+", " ", f"{' '.join(canon.artists[:2])} {canon.search_title}").strip()
        with self._ydl(extract_flat="in_playlist", playlistend=limit) as ydl:
            info = ydl.extract_info(f"scsearch{limit}:{q}", download=False)
        return [self._parse(e, canon) for e in (info or {}).get("entries") or [] if e and e.get("id")]

    def details(self, cand: AudioCandidate) -> AudioCandidate:
        with self._ydl() as ydl:
            info = ydl.extract_info(cand.extra.get("url") or cand.url, download=False)
        full = self._parse(info)
        full.official = cand.official
        fmts = [f for f in info.get("formats") or [] if f.get("acodec") not in (None, "none")]
        best = max(fmts, key=lambda f: f.get("abr") or 0, default=None)
        if best:
            full.bitrate = int(best.get("abr") or 0) or None
            full.ext = best.get("ext", "")
        return full

    def download(self, cand: AudioCandidate, dest: Path) -> Path:
        dest.mkdir(parents=True, exist_ok=True)
        with self._ydl(format="bestaudio/best", outtmpl=str(dest / f"sc{cand.id}.%(ext)s"), noplaylist=True) as ydl:
            info = ydl.extract_info(cand.extra.get("url") or cand.url, download=True)
            return Path(ydl.prepare_filename(info))
