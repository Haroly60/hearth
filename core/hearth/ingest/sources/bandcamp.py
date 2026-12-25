"""Bandcamp (2026-12-25): the artists' own pages, played there in full for free. A fallback only: of 58 songs the other sources did not
give it had 5 (Jane Remover, Big Baby Tape, Sebii, Shmu). What it streams is mp3 128: the store's better copy wins wherever there is one.
Only the artist's own page counts, not a fan's or a label's page of the same song; the sound is checked as of any other source."""

from __future__ import annotations

import re
from pathlib import Path

from ...library.dedup import _title_key, name_key
from ..canon import Canon
from .base import AudioCandidate, Source
from .youtube import YouTubeMusic, persist

SEARCH = "https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic"


def own_songs(results: list[dict], canon: Canon) -> list[dict]:
    """The song by this very name on a page of one of its artists."""
    artists = {name_key(a) for a in canon.artists}
    want = {_title_key(canon.title), _title_key(canon.search_title)}
    return [r for r in results if r.get("type") == "t" and name_key(r.get("band_name") or "") in artists
            and _title_key(r.get("name") or "") in want and re.match(r"https://[\w.-]+/track/", r.get("item_url_path") or "")]


class Bandcamp(Source):
    name = "bandcamp"

    def __init__(self, enabled: bool = True, http=None):
        self.enabled = enabled
        self._http = http

    def available(self) -> bool:
        return self.enabled

    @property
    def http(self):
        if self._http is None:
            import httpx

            self._http = httpx.Client(timeout=12, follow_redirects=True, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64)"})
        return self._http

    def search(self, canon: Canon, limit: int = 8) -> list[AudioCandidate]:
        r = self.http.post(SEARCH, json={"search_text": f"{canon.artists[0] if canon.artists else ''} {canon.search_title}".strip(),
                                         "search_filter": "t", "full_page": False, "fan_id": None})
        r.raise_for_status()
        out = []
        for x in own_songs((r.json().get("auto") or {}).get("results") or [], canon)[:2]:
            with YouTubeMusic()._ydl() as ydl:  # yt-dlp reads the page
                i = ydl.extract_info(x["item_url_path"], download=False) or {}
            if not i.get("formats"):  # sold only: there is nothing to play
                continue
            out.append(AudioCandidate(
                source=self.name, id=str(i.get("id") or x["id"]), title=i.get("track") or x["name"], artists=list(i.get("artists") or [x["band_name"]]),
                duration_ms=int(float(i.get("duration") or 0) * 1000), url=x["item_url_path"], ext="mp3", official=True, album=i.get("album")))
        return out

    def download(self, cand: AudioCandidate, dest: Path) -> Path:
        dest.mkdir(parents=True, exist_ok=True)
        with YouTubeMusic()._ydl(format="bestaudio/best", outtmpl=str(dest / f"bc{cand.id}.%(ext)s"), noplaylist=True) as ydl:
            info = persist(lambda: ydl.extract_info(cand.url, download=True), dest)
            return Path(ydl.prepare_filename(info))
