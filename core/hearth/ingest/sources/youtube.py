"""YouTube Music via yt-dlp. Prefers official "Topic"/YT Music song uploads over video clips
(clips often have intros and cuts). Audio is stored as delivered: never re-encoded."""

from __future__ import annotations

import re
import subprocess
from contextvars import ContextVar
import time
from collections.abc import Callable
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote_plus

from ...library.probe import ffmpeg_bin, ffmpeg_dir
from ...library.tags import split_artists
from ..canon import Canon
from .base import AudioCandidate, Source, is_net_error

_CLIP = re.compile(r"\b(official\s+(music\s+)?video|клип|mv|music video|visualizer|lyric video)\b", re.IGNORECASE)


def _quiet_logger():
    class L:
        def debug(self, *_):
            pass

        def warning(self, *_):
            pass

        def error(self, *_):
            pass

    return L()



def _uploaded(e: dict) -> int | None:
    """Upload time, unix seconds (None when the search result does not say)."""
    if e.get("timestamp"):
        return int(e["timestamp"])
    d = e.get("upload_date") or e.get("release_date")
    if d and re.fullmatch(r"\d{8}", str(d)):
        import calendar
        import time

        return calendar.timegm(time.strptime(str(d), "%Y%m%d"))
    return None


# a dead connection: yt-dlp's own 20 s × 11 tries was minutes per file (2026-12-07: «99 Problems» took 4 min to fail)
# a piece that did not download is a failed download: by default yt-dlp leaves it out and the track comes shorter or
# with a jump (2026-12-07, a friend: «в потоке много обрезанных треков»)
NET = {"socket_timeout": 10, "retries": 2, "fragment_retries": 3, "extractor_retries": 1, "skip_unavailable_fragments": False}
STALL_S = 40  # a download that brings nothing new for this long is over


def persist[T](run: Callable[[], T], dest: Path | None = None, stall_s: float = STALL_S) -> T:
    """Again after a broken connection, from where it stopped (yt-dlp keeps the pieces in `dest`), for as long as it
    moves on. 2026-12-08, a friend: a SoundCloud track is ~20 pieces, one that failed threw all of them away — 7 of 8
    downloads over a connection that breaks."""
    def size() -> int:
        return sum(p.stat().st_size for p in dest.glob("*") if p.is_file()) if dest and dest.exists() else 0

    best, since, wait = size(), time.monotonic(), 0.3
    while True:
        try:
            return run()
        except Exception as e:
            if not is_net_error(e):
                raise
            if (now := size()) > best:
                best, since, wait = now, time.monotonic(), 0.3
            elif time.monotonic() - since + wait > stall_s:
                raise
        time.sleep(wait)
        wait = min(wait * 2, 4)


BLOCK_S = 600
_blocked_until = 0.0


class YouTubeBlocked(RuntimeError):
    """«Sign in to confirm you're not a bot»: YouTube turned this address away for a while."""


def blocked() -> bool:
    return time.monotonic() < _blocked_until


_anyway: ContextVar[bool] = ContextVar("yt_anyway", default=False)


@contextmanager
def anyway():
    """A version the user picked by hand (or a friend's) is asked for even during the pause: one request, and a
    refusal is then said about it, not about some other track (2026-12-10: Clonnex «СВО» clip picked in a complaint
    failed in 0.2 s, the pause was left over from the complaint's own search)."""
    t = _anyway.set(True)
    try:
        yield
    finally:
        _anyway.reset(t)


@contextmanager
def _watch():
    """Seen the refusal → YouTube is left alone for 10 minutes: every further try only makes it last longer, and
    each track waited for failures (2026-12-06, a friend: a whole Deezer album «не грузит»)."""
    global _blocked_until
    if blocked() and not _anyway.get():
        raise YouTubeBlocked("YouTube временно не отдаёт музыку этому адресу")
    try:
        yield
    except Exception as e:
        if re.search(r"confirm you.{1,3}re not a bot", str(e)):
            from ..worker import log  # lazy: worker imports the pipeline, which imports this

            log(f"youtube: refused («not a bot»), paused for {BLOCK_S // 60} min")
            _blocked_until = time.monotonic() + BLOCK_S
            raise YouTubeBlocked("YouTube временно не отдаёт музыку этому адресу") from None
        raise


class YouTubeMusic(Source):
    name = "youtube"

    def __init__(self, enabled: bool = True):
        self.enabled = enabled

    def available(self) -> bool:
        if not self.enabled or blocked():
            return False
        import importlib.util

        # find_spec, not import: yt_dlp is loaded only when a search/download really runs
        return importlib.util.find_spec("yt_dlp") is not None

    def _ydl(self, **opts):
        import yt_dlp

        loc = ffmpeg_dir()  # HLS fixups need ffmpeg; shortcuts may start us with a PATH yt-dlp does not search
        return yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "logger": _quiet_logger(), **NET,
                                 **({"ffmpeg_location": loc} if loc else {}), **opts})

    @staticmethod
    def _parse(e: dict, official_hint: bool) -> AudioCandidate:
        uploader = e.get("channel") or e.get("uploader") or ""
        topic = uploader.endswith(" - Topic")
        artists = list(e.get("artists") or []) or ([e["artist"]] if e.get("artist") else [])
        title = e.get("track") or e.get("title") or ""
        if not artists:
            # "Artist1, Artist2 - Title" style video titles
            m = re.split(r"\s+[-–—]\s+", title, maxsplit=1)
            if len(m) == 2:
                artists, title = split_artists(m[0]), m[1]
            elif uploader:
                artists = [uploader.removesuffix(" - Topic")]
        dur = e.get("duration") or 0
        return AudioCandidate(
            source="youtube", id=e.get("id", ""), title=title, artists=[a for a in artists if a],
            duration_ms=int(float(dur) * 1000), url=e.get("url") or f"https://music.youtube.com/watch?v={e.get('id')}",
            official=topic or official_hint or bool(e.get("artists")) and not _CLIP.search(e.get("title") or ""),
            album=e.get("album"), description=(e.get("description") or "")[:500],
            extra={"uploader": uploader, "video_title": e.get("title"), "topic": topic, "uploaded": _uploaded(e),
                   # the label's current master, as the stores have it (a store edit replaces it everywhere)
                   "store_copy": topic or bool(re.match(r"Provided to YouTube by", e.get("description") or ""))},
        )

    def search_songs(self, canon: Canon, limit: int = 5) -> list[AudioCandidate]:
        """YouTube Music «songs» only (the label's uploads): the quick path of a track the player waits for."""
        q = re.sub(r"\s+", " ", re.sub(r"[-–—]+", " ", f"{' '.join(canon.artists[:2])} {canon.search_title}")).strip()
        with self._ydl(extract_flat="in_playlist", playlistend=limit) as ydl:
            info = ydl.extract_info(f"https://music.youtube.com/search?q={quote_plus(q)}#songs", download=False)
        return [self._parse(e, True) for e in (info or {}).get("entries") or [] if e and e.get("id")]

    def search(self, canon: Canon, limit: int = 8) -> list[AudioCandidate]:
        # YouTube treats "-word" as "exclude word": "нет-нет" must not become "нет -нет"
        q = re.sub(r"[-–—]+", " ", f"{' '.join(canon.artists[:2])} {canon.search_title}")
        q = re.sub(r"\s+", " ", q).strip()
        out: list[AudioCandidate] = []
        seen: set[str] = set()
        err: Exception | None = None
        with self._ydl(extract_flat="in_playlist", playlistend=limit) as ydl:
            for url, official in ((f"https://music.youtube.com/search?q={quote_plus(q)}#songs", True),
                                  (f"ytsearch{limit}:{q}", False)):
                try:
                    info = ydl.extract_info(url, download=False)
                except Exception as e:
                    err = e
                    continue
                for e in (info or {}).get("entries") or []:
                    if e and e.get("id") and e["id"] not in seen:
                        seen.add(e["id"])
                        out.append(self._parse(e, official))
        if not out and err is not None:
            raise err  # «did not answer» is not «found nothing»
        return out  # both YT Music songs and plain YouTube: rare tracks often exist only as uploads

    def search_videos(self, q: str, limit: int = 8) -> list[dict]:
        """«Поиск» → «Видео с YouTube» (owner 2026-12-17): plain YouTube, not YouTube Music — songs only uploaded as
        videos (leaks, fan uploads, live). Cards: {id, title, artists, uploader, duration_ms, cover, url}."""
        q = re.sub(r"\s+", " ", re.sub(r"[-–—]+", " ", q)).strip()
        with self._ydl(extract_flat="in_playlist", playlistend=limit) as ydl:
            info = ydl.extract_info(f"ytsearch{limit}:{q}", download=False)
        out = []
        for e in (info or {}).get("entries") or []:
            if not e or not e.get("id") or e.get("live_status") in ("is_live", "is_upcoming"):
                continue
            ms = int(float(e.get("duration") or 0) * 1000)
            if not 30_000 <= ms <= 15 * 60_000:  # shorts, hour-long mixes
                continue
            # the video's own title and its channel as the author (owner 2026-12-18): «Рядом С Тобой - Gone.Fludd
            # (cover)» by cherilady was read as artist «Рядом С Тобой», title «Gone.Fludd (cover)»
            uploader = (e.get("channel") or e.get("uploader") or "").removesuffix(" - Topic").strip()
            out.append({"id": e["id"], "title": (e.get("title") or "").strip(), "artists": [uploader] if uploader else [],
                        "uploader": uploader, "duration_ms": ms, "url": f"https://www.youtube.com/watch?v={e['id']}",
                        "cover": None})
        return out

    def details(self, cand: AudioCandidate) -> AudioCandidate:
        """Full metadata for a shortlisted result (artists list, best audio bitrate)."""
        with _watch(), self._ydl() as ydl:
            info = ydl.extract_info(f"https://music.youtube.com/watch?v={cand.id}", download=False)
        full = self._parse(info, cand.official)
        fmts = [f for f in info.get("formats") or [] if f.get("vcodec") == "none" and f.get("acodec") not in (None, "none")]
        best = max(fmts, key=lambda f: f.get("abr") or 0, default=None)
        if best:
            full.bitrate = int(best.get("abr") or 0) or None
            full.ext = best.get("ext", "")
        full.official = full.official or cand.official
        return full

    def download(self, cand: AudioCandidate, dest: Path) -> Path:
        dest.mkdir(parents=True, exist_ok=True)
        with _watch(), self._ydl(format="bestaudio/best", outtmpl=str(dest / f"{cand.id}.%(format_id)s.%(ext)s"), noplaylist=True) as ydl:
            info = persist(lambda: ydl.extract_info(f"https://music.youtube.com/watch?v={cand.id}", download=True), dest)
            path = Path(ydl.prepare_filename(info))
        # webm/opus -> .opus container: stream copy only (lossy -> lossy is never re-encoded)
        if path.suffix == ".webm" and (info.get("acodec") or "").startswith("opus"):
            out = path.with_suffix(".opus")
            r = subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-i", str(path), "-map", "0:a:0", "-c", "copy", str(out)],
                               capture_output=True)
            if r.returncode == 0:
                path.unlink(missing_ok=True)
                path = out
        return path
