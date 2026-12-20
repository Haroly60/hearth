"""hitparad.fm (2026-12-05): an old MP3 mirror (320 kbps mostly) whose uploads often predate the edits Russian
labels made later (muted drug words: «шишки», «сативы» — YouTube Music and even the Deezer preview carry the
edit). A fallback only: asked when the song's lyrics have words that get censored, or when YouTube / SoundCloud
found nothing. Files are stored as delivered. The site may change or vanish: a failure is told (pipeline._answers)."""

from __future__ import annotations

import base64
import json
import re
from pathlib import Path
from urllib.parse import quote

from ...library.tags import split_artists
from ..canon import Canon
from .base import AudioCandidate, Source

BASE = "https://hitparad.fm"
_UA = "Mozilla/5.0 (X11; Linux x86_64)"  # the site answers plain browsers only; no personal data
# one track object inside the page's RSC payload (quotes are escaped there)
_ITEM = re.compile(r'\{"id":(\d+),"artist":"((?:[^"\\]|\\.)*)","title":"((?:[^"\\]|\\.)*)","version":"((?:[^"\\]|\\.)*)",'
                   r'"duration":(\d+),"bitrate":(\d+),"size":(\d+),"play":"(https?://[^"]+)"')


def _unescape(s: str) -> str:
    try:
        return json.loads(f'"{s}"')
    except ValueError:
        return s


def parse_items(html: str) -> list[AudioCandidate]:
    """Track objects from a search / track page, oldest upload first (older uploads are less often edited)."""
    text = html.replace('\\"', '"')
    out: dict[str, AudioCandidate] = {}
    for m in _ITEM.finditer(text):
        tid, artist, title, version, dur, br, size, play = m.groups()
        if tid in out:
            continue
        title = _unescape(title)
        version = _unescape(version)
        out[tid] = AudioCandidate(
            source="hitparad", id=tid, title=f"{title} ({version})" if version else title,
            artists=split_artists(re.sub(r"\s+feat\.?\s+", ", ", _unescape(artist), flags=re.I)),
            duration_ms=int(dur) * 1000, url=play, ext="mp3", bitrate=int(br) or None,
            extra={"size": int(size), "page": f"{BASE}/track/{tid}"},
        )
    return sorted(out.values(), key=lambda c: int(c.id))


class HitParad(Source):
    name = "hitparad"

    def __init__(self, enabled: bool = True, http=None):
        self.enabled = enabled
        self._http = http

    def available(self) -> bool:
        return self.enabled

    @property
    def http(self):
        if self._http is None:
            import httpx

            self._http = httpx.Client(timeout=20, follow_redirects=True, headers={"User-Agent": _UA})
        return self._http

    def search(self, canon: Canon, limit: int = 8) -> list[AudioCandidate]:
        q = re.sub(r"[^\w\s]+", " ", f"{' '.join(canon.artists[:1])} {canon.search_title}")
        q = re.sub(r"\s+", " ", q).strip().lower()
        if len(q) < 2:
            return []
        r = self.http.get(f"{BASE}/tracks/{quote(q)}")
        found = parse_items(r.text) if r.status_code == 200 else []
        # nothing found = the site's own page, with 404; anything else (403, 500, a provider's «blocked» page) is a
        # refusal and must not pass for «no such track» (2026-12-20)
        if not found and not (r.status_code in (200, 404) and "Hitparad.fm" in r.text):
            raise RuntimeError(f"hitparad did not answer: HTTP {r.status_code}")
        return found[: limit * 2]

    def download(self, cand: AudioCandidate, dest: Path) -> Path:
        dest.mkdir(parents=True, exist_ok=True)
        path = dest / f"hp{cand.id}.mp3"
        with self.http.stream("GET", cand.url) as r:
            r.raise_for_status()
            if "audio" not in r.headers.get("content-type", "audio"):
                raise ValueError(f"not audio: {r.headers.get('content-type')}")
            with path.open("wb") as f:
                for chunk in r.iter_bytes(1 << 16):
                    f.write(chunk)
        if path.stat().st_size < 100_000:
            path.unlink(missing_ok=True)
            raise ValueError("file too small")
        return path


def mirror_path(play_url: str) -> str:
    """The real file behind a play link (base64 of the mirror URL) — for logs only."""
    try:
        return base64.b64decode(play_url.rsplit("/", 1)[1] + "==").decode("utf-8", "replace")
    except Exception:
        return play_url
