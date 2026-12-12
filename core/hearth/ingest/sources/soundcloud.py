"""SoundCloud via yt-dlp (2026-12-05): many artists upload their own (often uncensored) versions there.
Some re-uploads are censored too — the same originality checks apply as to every source. Audio is stored as
delivered (HLS AAC is remuxed, never re-encoded)."""

from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from ...library.probe import ffmpeg_dir
from ...library.tags import split_artists
from ...metadata.normalize import artist_sim, mixed_script
from ..canon import Canon
from . import hls
from .base import AudioCandidate, Source
from .youtube import NET, _quiet_logger, persist


_BARE_MARK = re.compile(r"\s+(remix|ремикс|slowed(?: \+ reverb)?|sped up|speed up|nightcore)\s*$", re.I)


def _best_split(raw: str, canon: Canon, first: tuple[list[str], str]) -> tuple[list[str], str]:
    """Re-uploads write «Title - Artists» and «17 - Seventeen,treepside,pinq - Usb Remix» too (2026-12-12: the
    USB remix was there twice, read as the title «17 SEVENTEEN, treepside, PINQ»): of every place to cut and
    both orders, the one that fits the asked song best. The usual «Artist - Title» wins a tie."""
    from ...metadata.normalize import artist_coverage, title_sim

    parts = re.split(r"\s+[-–—]\s+", raw)

    def fit(o: tuple[list[str], str]) -> float:
        return title_sim(_BARE_MARK.sub(r" (\1)", o[1]), canon.search_title) + 0.5 * artist_coverage(canon.artists, o[0])

    best, top = first, fit(first)
    for i in range(1, len(parts)):
        a, t = " - ".join(parts[:i]), " - ".join(parts[i:])
        for o in ((split_artists(a), t), (split_artists(t), a)):
            if (f := fit(o)) > top + 0.05:
                best, top = o, f
    return best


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
        return yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "logger": _quiet_logger(), **NET, "socket_timeout": 6,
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
        if canon is not None and len(m) == 2:
            artists, title = _best_split(raw, canon, (artists, title))
        title = _BARE_MARK.sub(r" (\1)", title)  # «Usb Remix» → «Usb (Remix)»: the title is «Usb»
        # the artist's own account counts as official (a label / artist upload, not a fan re-upload)
        official = bool(canon and canon.artists and uploader and artist_sim(uploader, canon.artists[0]) >= 0.85
                        and not mixed_script(uploader))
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
        # two artists: also by the first alone (2026-12-07: with «Kizaru» in the query Big Baby Tape's own «99 Problems»
        # was not among the results, only DRM-protected and altered copies)
        qs = [re.sub(r"\s+", " ", f"{' '.join(canon.artists[:n])} {canon.search_title}").strip()
              for n in ((2, 1) if len(canon.artists) > 1 else (1,))]

        def ask(q: str) -> list[dict]:
            with self._ydl(extract_flat="in_playlist", playlistend=limit) as ydl:
                return (persist(lambda: ydl.extract_info(f"scsearch{limit}:{q}", download=False), stall_s=8) or {}).get("entries") or []

        with ThreadPoolExecutor(len(qs)) as pool:
            found = {str(e["id"]): e for es in pool.map(ask, qs) for e in es if e and e.get("id")}
        return [self._parse(e, canon) for e in found.values()]

    def details(self, cand: AudioCandidate) -> AudioCandidate:
        with self._ydl() as ydl:
            info = ydl.extract_info(cand.extra.get("url") or cand.url, download=False)
        full = self._parse(info)
        full.official = cand.official
        full.title, full.artists = cand.title, cand.artists  # read against the asked song (_best_split)
        fmts = [f for f in info.get("formats") or [] if f.get("acodec") not in (None, "none")]
        best = max(fmts, key=lambda f: f.get("abr") or 0, default=None)
        if best:
            full.bitrate = int(best.get("abr") or 0) or None
            full.ext = best.get("ext", "")
        return full

    def download(self, cand: AudioCandidate, dest: Path) -> Path:
        dest.mkdir(parents=True, exist_ok=True)
        with self._ydl(format="bestaudio/best", outtmpl=str(dest / f"sc{cand.id}.%(format_id)s.%(ext)s"), noplaylist=True) as ydl:
            url = cand.extra.get("url") or cand.url

            def pieces() -> Path:  # the links in it live for minutes: asked for again every time
                i = ydl.extract_info(url, download=False)
                if not str(i.get("protocol") or "").startswith("m3u8"):
                    raise hls.NotPlain
                return hls.fetch(i["url"], i.get("http_headers") or {}, dest, f"sc{cand.id}.{i['format_id']}", i["ext"], NET.get("proxy"))

            try:
                return persist(pieces, dest)
            except hls.NotPlain:
                pass
            info = ydl.extract_info(url, download=True)
            return Path(ydl.prepare_filename(info))
