"""Thin wrappers over public metadata APIs (Deezer, iTunes, MusicBrainz, LRCLIB)."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from .http import ApiClient


def dz_pic(url: str | None) -> str | None:
    """Deezer gives a grey picture for a cover it does not have yet (a release of today): its address has no name in it
    (…/cover//1000x1000…). It was kept as the cover (owner 2026-12-25, dekma «SAME AS ME»)."""
    return url if url and "/cover//" not in url else None


@dataclass
class Candidate:
    source: str
    source_id: str
    title: str
    artists: list[str]
    duration_ms: int
    album: str | None = None
    album_id: str | None = None
    album_artists: list[str] = field(default_factory=list)
    track_no: int | None = None
    disc_no: int | None = None
    year: int | None = None
    isrc: str | None = None
    explicit: bool | None = None
    cover_url: str | None = None
    preview: str | None = None  # 30 s store preview, for the local fingerprint check
    raw: dict[str, Any] = field(default_factory=dict)


def _year(date: str | None) -> int | None:
    try:
        return int(date[:4]) if date else None
    except ValueError:
        return None


def dz_album_tracks(api: ApiClient, album: dict, cache: bool = True) -> list[dict]:
    """An album's whole tracklist. /album/{id} embeds at most 25 tracks (dekma «MASS EXTERMINATION»: nb_tracks 32,
    25 in tracks.data): the rest only through /album/{id}/tracks, paged."""
    rows = list(((album or {}).get("tracks") or {}).get("data") or [])
    nb = (album or {}).get("nb_tracks") or 0
    if not album.get("id") or nb <= len(rows):
        return rows
    out: list[dict] = []
    while len(out) < nb:
        page = api.get_json(f"{Deezer.BASE}/album/{album['id']}/tracks", {"limit": 100, "index": len(out)}, cache=cache) or {}
        data = page.get("data") or []
        if not data:
            break
        out += data
    return out if len(out) > len(rows) else rows


class Deezer:
    BASE = "https://api.deezer.com"

    def __init__(self, api: ApiClient):
        self.api = api

    @staticmethod
    def _cand(d: dict) -> Candidate:
        title = d.get("title_short") or d.get("title") or ""
        version = (d.get("title_version") or "").strip()
        if version and "feat" not in version.lower():
            title = f"{title} {version}"
        artists = [c["name"] for c in d.get("contributors") or []] or [d.get("artist", {}).get("name", "")]
        alb = d.get("album") or {}
        return Candidate(
            source="deezer", source_id=str(d["id"]), title=title, artists=artists,
            duration_ms=int(d.get("duration") or 0) * 1000, album=alb.get("title"),
            album_id=str(alb["id"]) if alb.get("id") else None,
            album_artists=[d.get("artist", {}).get("name", "")],
            track_no=d.get("track_position"), disc_no=d.get("disk_number"),
            year=_year(d.get("release_date") or alb.get("release_date")), isrc=d.get("isrc"),
            explicit=d.get("explicit_lyrics"), cover_url=dz_pic(alb.get("cover_xl")), preview=d.get("preview") or None, raw=d,
        )

    def search(self, artist: str, title: str, limit: int = 10) -> list[Candidate]:
        out: list[Candidate] = []
        seen = set()
        for q in (f'artist:"{artist}" track:"{title}"', f"{artist} {title}"):
            res = self.api.get_json(f"{self.BASE}/search", {"q": q, "limit": limit}) or {}
            for d in res.get("data") or []:
                if d.get("id") not in seen and d.get("type", "track") == "track":
                    seen.add(d.get("id"))
                    out.append(self._cand(d))
            if out:
                break
        return out

    def track(self, track_id: str, fresh: bool = False) -> Candidate | None:
        """fresh: bypass the response cache (the signed preview URL in a cached answer has expired)."""
        d = self.api.get_json(f"{self.BASE}/track/{track_id}", cache=not fresh)
        if not d or "error" in d:
            return None
        return self._cand(d)

    def by_isrc(self, isrc: str) -> Candidate | None:
        d = self.api.get_json(f"{self.BASE}/track/isrc:{isrc}")
        if not d or "error" in d:
            return None
        return self._cand(d)


class ITunes:
    BASE = "https://itunes.apple.com/search"

    def __init__(self, api: ApiClient):
        self.api = api

    def search(self, artist: str, title: str, country: str = "US") -> list[Candidate]:
        res = self.api.get_json(self.BASE, {"term": f"{artist} {title}", "entity": "song", "limit": 10,
                                            "country": country}) or {}
        out = []
        for d in res.get("results") or []:
            art = d.get("artworkUrl100")
            out.append(Candidate(
                source="itunes", source_id=str(d.get("trackId")), title=d.get("trackName", ""),
                artists=[d.get("artistName", "")], duration_ms=int(d.get("trackTimeMillis") or 0),
                album=d.get("collectionName"), album_id=str(d.get("collectionId") or ""),
                album_artists=[d.get("collectionArtistName") or d.get("artistName", "")],
                track_no=d.get("trackNumber"), disc_no=d.get("discNumber"), year=_year(d.get("releaseDate")),
                explicit=d.get("trackExplicitness") == "explicit",
                cover_url=art.replace("100x100bb", "3000x3000bb") if art else None,
                preview=d.get("previewUrl") or None, raw=d,
            ))
        return out


    def by_upc(self, upc: str, country: str = "US") -> list[dict]:
        """The songs of a release in one country's store, whatever the caller's IP. [] = not sold there."""
        res = self.api.get_json("https://itunes.apple.com/lookup", {"upc": upc, "entity": "song", "limit": 200, "country": country}) or {}
        return [d for d in res.get("results") or [] if d.get("wrapperType") == "track"]


class MusicBrainz:
    BASE = "https://musicbrainz.org/ws/2"

    def __init__(self, api: ApiClient):
        self.api = api

    def recording_by_isrc(self, isrc: str) -> dict | None:
        d = self.api.get_json(f"{self.BASE}/isrc/{isrc}", {"fmt": "json", "inc": "artist-credits+releases"})
        recs = (d or {}).get("recordings") or []
        return recs[0] if recs else None


class LrcLib:
    BASE = "https://lrclib.net/api"

    def __init__(self, api: ApiClient):
        self.api = api

    def find(self, title: str, artist: str, album: str | None, duration_ms: int, cache: bool = True) -> dict | None:
        """The text for this title / artist / length. A censored edit's text (disclaimer, «п-», ПАРАНОЙЯ «Шофёр»)
        gives way to another entry of the same length without those marks — the original words; the result then
        says `replaced_edit` (the store's audio is the edit all the same). A search hit counts only with the same
        title and artist: LRCLIB's search is fuzzy, and the length alone took «Funeral — last night» for
        «last time» (2026-12-06, owner)."""
        from ..ingest.pipeline import edit_marks
        from ..library.dedup import _title_key, name_key

        tk, ak = _title_key(title), name_key(artist)

        def same(r: dict) -> bool:
            names = {name_key(a) for a in re.split(r",|&|/| feat\.? | ft\.? | x ", r.get("artistName") or "")}
            return _title_key(r.get("trackName") or "") == tk and (ak in names or name_key(r.get("artistName") or "") == ak)

        params = {"track_name": title, "artist_name": artist, "duration": round(duration_ms / 1000)}
        if album:
            params["album_name"] = album
        d = self.api.get_json(f"{self.BASE}/get", params, cache=cache)
        if d and (d.get("syncedLyrics") or d.get("plainLyrics")):
            marks = edit_marks(d.get("syncedLyrics") or "", d.get("plainLyrics") or "")
            if not marks:
                return d
            res = self.api.get_json(f"{self.BASE}/search", {"track_name": title, "artist_name": artist}, cache=cache) or []
            for r in res:
                if (same(r) and abs((r.get("duration") or 0) * 1000 - duration_ms) <= 3000 and r.get("syncedLyrics")
                        and not edit_marks(r["syncedLyrics"], r.get("plainLyrics") or "")):  # both texts clean
                    return {**r, "replaced_edit": marks}
            return d
        res = self.api.get_json(f"{self.BASE}/search", {"track_name": title, "artist_name": artist}, cache=cache) or []
        best = None
        for r in res:
            if abs((r.get("duration") or 0) * 1000 - duration_ms) > 3000 or not same(r):
                continue
            if r.get("syncedLyrics"):
                return r
            if best is None and r.get("plainLyrics"):
                best = r
        return best


_LRC_TIME = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")


def lrc_end_ms(text: str) -> int:
    """Time of the last timestamped line (0 if none)."""
    last = 0
    for m in _LRC_TIME.finditer(text or ""):
        last = max(last, int((int(m.group(1)) * 60 + float(m.group(2))) * 1000))
    return last


class NetEase:
    """Second source of synced lyrics (after LRCLIB): NetEase Cloud Music's public web API (unofficial, no key).
    Strict match — a wrong text is worse than none: same title, an artist in common, duration ±3 s,
    and the LRC must not run past the song."""

    BASE = "https://music.163.com/api"

    def __init__(self, api: ApiClient):
        self.api = api

    def find(self, title: str, artist: str, duration_ms: int, cache: bool = True) -> dict | None:
        from ..library.dedup import _title_key, name_key

        res = self.api.get_json(f"{self.BASE}/search/get", {"s": f"{title} {artist}", "type": 1, "limit": 10},
                                cache=cache) or {}
        tk, ak = _title_key(title), {name_key(a) for a in re.split(r",|&| feat\.? | ft\.? |\bx\b", artist) if a.strip()}
        for song in (res.get("result") or {}).get("songs") or []:
            if abs((song.get("duration") or 0) - duration_ms) > 3000:
                continue
            if _title_key(song.get("name", "")) != tk:
                continue
            if not ak & {name_key(a.get("name", "")) for a in song.get("artists") or []}:
                continue
            d = self.api.get_json(f"{self.BASE}/song/lyric", {"id": song["id"], "lv": 1, "kv": 1, "tv": -1},
                                  cache=cache) or {}
            lrc = ((d.get("lrc") or {}).get("lyric") or "").strip()
            end = lrc_end_ms(lrc)
            if not end or end > duration_ms + 3000:
                continue  # plain text pretending to be LRC, or a longer version
            # NetEase puts credits ("作词 : …") as timed lines at 0:00 — drop them
            lines = [ln for ln in lrc.splitlines() if not re.match(r"\[[\d:.]+\]\s*(作词|作曲|编曲|制作人|混音|母带|和声|吉他|贝斯|鼓|录音)\s*[:：]", ln)]
            return {"syncedLyrics": "\n".join(lines), "source": "netease", "id": song["id"]}
        return None
