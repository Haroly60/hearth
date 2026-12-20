"""Canon resolution (SPEC §6.2): what recording is actually being asked for.
Canon = {title, artists[] (full credit incl. feat.), duration_ms, isrc, explicit, album, year}.
If both explicit and clean releases exist, the canon is always the explicit one."""

from __future__ import annotations

import csv
import io
import re
from dataclasses import asdict, dataclass, field
from difflib import SequenceMatcher
from html import unescape
from typing import Any

from ..library.tags import clean_title, split_artists
from ..metadata.http import ApiClient
from ..metadata.normalize import artist_coverage, norm, norm_title, title_sim, version_markers
from ..metadata.sources import Candidate, Deezer


@dataclass
class Canon:
    title: str
    artists: list[str]
    duration_ms: int = 0
    isrc: str | None = None
    explicit: bool | None = None
    album: str | None = None
    year: int | None = None
    deezer_id: str | None = None
    preview: str | None = None
    cover_url: str | None = None
    source: str = "query"  # query | csv | spotify | deezer | library | text (only the typed text: never auto)
    extra: dict[str, Any] = field(default_factory=dict)

    def to_json(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_json(d: dict) -> Canon:
        return Canon(**{k: v for k, v in d.items() if k in Canon.__dataclass_fields__})

    @property
    def search_title(self) -> str:
        """The title for source searches: without «(Prod. X)» (Deezer keeps it in the title; with it the hitparad
        mirror finds nothing and the rest look for the producers — owner 2026-12-05, Big Baby Tape «Surname»)."""
        from ..library.tags import _PROD

        return _PROD.sub("", self.title).strip() or self.title

    @property
    def query_text(self) -> str:
        return f"{', '.join(self.artists)} - {self.title}"


def _from_candidate(c: Candidate, source: str) -> Canon:
    return Canon(title=c.title, artists=c.artists, duration_ms=c.duration_ms, isrc=c.isrc, explicit=c.explicit,
                 album=c.album, year=c.year, deezer_id=c.source_id if c.source == "deezer" else None,
                 preview=c.preview, cover_url=c.cover_url, source=source)


def parse_query(q: str) -> tuple[list[str], str]:
    """"Artist1, Artist2 - Title (feat. X)" -> (artists, title). Without a dash, artists = []."""
    q = q.strip()
    m = re.split(r"\s+[-–—]\s+", q, maxsplit=1)
    if len(m) == 2:
        artists, title = split_artists(m[0]), m[1]
    else:
        artists, title = [], q
    title, feats = clean_title(title)
    return artists + [f for f in feats if f not in artists], title


_DASH = re.compile(r"\s[-–—]\s")


def _words(s: str) -> list[str]:
    w = norm(s).split()
    return w[1:] if len(w) > 1 and w[0] == "the" else w


def named_title(q: str, artists: list[str]) -> str | None:
    """«big baby tape errday» typed without a dash, for a candidate by Big Baby Tape → «errday»: the query without
    the candidate's artists at its start / end. None = the query names none of them, or nothing but them."""
    left, hit = _words(q), False
    again = True
    while again:
        again = False
        for a in artists:
            w = _words(a)
            n = len(w)
            if not w or n >= len(left):
                continue
            if left[:n] == w or left[-n:] == w:
                left = left[n:] if left[:n] == w else left[:-n]
                if len(left) > 1 and left[-1] == "the":
                    left.pop()
                hit = again = True
    return " ".join(left) if hit else None


def text_score(q: str, artists: list[str], title: str, c: Candidate) -> float:
    """How well a Deezer track fits the typed text (`artists`, `title` = parse_query(q)), without version markers."""
    if not _DASH.search(q) and (rest := named_title(q, c.artists)) is not None and (ts := title_sim(rest, c.title)) >= 0.6:
        return 0.4 + 0.6 * ts + 0.06  # the artist was named too: before a stranger's «The Beatles' Yesterday»
    ts = title_sim(title, c.title)
    if not artists:
        return ts if ts >= 0.85 else ts - 0.3  # no artist to lean on («funeral last time» became «One Last Time»)
    # the right artist does not make another song of theirs the one asked for («Sqwore - Зая» became «завтра»)
    return 0.6 * ts + 0.4 * artist_coverage(artists[:1], c.artists) - (0.5 if ts < 0.6 else 0)


LOOKS_LIKE = 0.65  # «на красном» ~ «На грязном (Диана)» 0.70; the artist's other songs are under 0.2


def _cand_of(c: Canon) -> Candidate:
    return Candidate(source="deezer", source_id=c.deezer_id or "", title=c.title, artists=c.artists, duration_ms=c.duration_ms)


def _slice(q: str, name: str) -> str:
    """The words of the query as typed that make this normalized name."""
    w = q.split()
    return next((" ".join(w[i:j]) for i in range(len(w)) for j in range(i + 1, len(w) + 1) if norm(" ".join(w[i:j])) == name), name)


class CanonResolver:
    def __init__(self, api: ApiClient):
        self.api = api
        self.deezer = Deezer(api)

    def _prefer_explicit(self, c: Candidate) -> Candidate:
        """Same song, same artists, similar length: if an explicit release exists, use it."""
        if c.explicit:
            return c
        for alt in self.deezer.search(c.artists[0] if c.artists else "", norm_title(c.title)):
            if (alt.explicit and title_sim(alt.title, c.title) >= 0.9 and artist_coverage(c.artists[:1], alt.artists) == 1
                    and abs(alt.duration_ms - c.duration_ms) <= 4000
                    and version_markers(alt.title) == version_markers(c.title)):
                full = self.deezer.track(alt.source_id) or alt
                return full
        return c

    def from_text(self, q: str) -> Canon | None:
        artists, title = parse_query(q)
        cands = self.deezer.search(artists[0] if artists else "", title) if artists else []
        if not cands:
            res = self.api.get_json(f"{Deezer.BASE}/search", {"q": q, "limit": 10}) or {}
            cands = [Deezer._cand(d) for d in res.get("data") or []]
        wanted_markers = version_markers(q)

        def score(c: Candidate) -> float:
            s = text_score(q, artists, title, c)
            if version_markers(c.title) - wanted_markers:
                s -= 0.4  # asked for the song, not its remix / sped-up edit
            return s

        ranked = sorted(cands, key=score, reverse=True)
        if ranked and not _DASH.search(q) and score(ranked[0]) < 0.6:
            # search results name the first artist only: «white punk isaeva шипы / дюраг» needs the full credits
            named = [c for c in ranked if named_title(q, c.artists) is not None][:3]
            full = [self.deezer.track(c.source_id) or c for c in named]
            ranked = sorted(full, key=score, reverse=True)
        if not ranked or score(ranked[0]) < 0.6:
            return None
        best = self.deezer.track(ranked[0].source_id) or ranked[0]
        return _from_candidate(self._prefer_explicit(best), "deezer")

    def options(self, q: str, limit: int = 8) -> list[Canon]:
        """«Какой это трек?»: Deezer tracks that could be meant by a text query, best first.
        Several songs share a title, so the user picks instead of us guessing."""
        artists, title = parse_query(q)
        res = self.api.get_json(f"{Deezer.BASE}/search", {"q": q, "limit": 25}) or {}
        cands = [Deezer._cand(d) for d in res.get("data") or [] if d.get("type", "track") == "track"]
        if artists:
            cands += [c for c in self.deezer.search(artists[0], title) if c.source_id not in {x.source_id for x in cands}]
        wanted = version_markers(q)

        def score(c: Candidate) -> float:
            s = text_score(q, artists, title or q, c)
            if version_markers(c.title) - wanted:
                s -= 0.3
            return s + 0.05 * bool(c.explicit)

        ranked = sorted(cands, key=score, reverse=True)[: limit + 4]
        # search answers name the main artist only: the full track names everyone, so a remix credited to its remixer
        # («USB» by 17 SEVENTEEN, treepside, pinq) is told from the album song (2026-12-12: shown as one row)
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(6) as pool:
            ranked = [f or c for c, f in zip(ranked, pool.map(lambda c: self._full(c), ranked), strict=True)]
        out, seen = [], set()
        for c in ranked:
            key = (norm_title(c.title), tuple(sorted(a.lower() for a in c.artists)), round(c.duration_ms / 4000))
            if key in seen:  # the same recording on a single and on the album: show once
                continue
            seen.add(key)
            canon = _from_candidate(c, "deezer")
            canon.extra["album_id"] = int(c.album_id) if c.album_id else None  # «к альбому» in the search results
            out.append(canon)
            if len(out) >= limit:
                break
        return out

    def guess(self, q: str, limit: int = 3) -> list[Canon]:
        """«Возможно, ты искал»: a misremembered title (2026-12-20, a friend: «платина на красном» is «На грязном
        (Диана)»). Only when the catalog has nothing that fits the text: the query names an artist, and the rest of it
        looks like the title of one of their songs. Shown, never added by itself."""
        artists, title = parse_query(q)
        if any(text_score(q, artists, title or q, _cand_of(c)) >= 0.6 for c in self.options(q)):
            return []
        words = norm(q).split()
        if artists:
            cuts = [(norm(artists[0]), norm(title))]
        else:
            cuts = [x for n in (4, 3, 2, 1) if n < len(words)
                    for x in ((" ".join(words[:n]), " ".join(words[n:])), (" ".join(words[-n:]), " ".join(words[:-n])))]
        for name, rest in cuts:  # the longest name first: «big baby tape …», not the artist «Big»
            if len(rest) < 4 or len(name) < 2:
                continue
            raw = artists[0] if artists else _slice(q, name)
            found = (self.api.get_json(f"{Deezer.BASE}/search/artist", {"q": raw, "limit": 10}) or {}).get("data") or []
            same = [a for a in found if norm(a.get("name", "")) == name]
            if not same:
                continue
            a = max(same, key=lambda x: x.get("nb_fan") or 0)
            # «top» alone may hold a few songs only (4 for Платина)
            rows = [d for url, p in ((f"{Deezer.BASE}/artist/{a['id']}/top", {"limit": 100}),
                                     (f"{Deezer.BASE}/search", {"q": f'artist:"{a["name"]}"', "limit": 100}))
                    for d in (self.api.get_json(url, p) or {}).get("data") or []]
            best: dict[str, tuple[float, Candidate]] = {}
            for c in (Deezer._cand(d) for d in rows):
                if name not in {norm(x) for x in c.artists}:
                    continue
                like = max(SequenceMatcher(None, rest, t).ratio() for t in (norm(c.title), norm_title(c.title)))
                k = norm_title(c.title)
                if like >= LOOKS_LIKE and (k not in best or like > best[k][0]):
                    best[k] = (like, c)
            top = sorted(best.values(), key=lambda x: -x[0])
            out = []
            for like, c in top[:limit]:
                if like < top[0][0] - 0.15:
                    break
                c = self._full(c) or c
                canon = _from_candidate(c, "deezer")
                canon.extra["album_id"] = int(c.album_id) if c.album_id else None
                out.append(canon)
            if out:
                return out
        return []

    def _full(self, c: Candidate) -> Candidate | None:
        try:
            f = self.deezer.track(c.source_id)
        except Exception:
            return None
        if f is not None and not f.album_id:
            f.album_id = c.album_id
        return f

    def from_deezer_id(self, deezer_id: str) -> Canon | None:
        c = self.deezer.track(deezer_id)
        return _from_candidate(self._prefer_explicit(c), "deezer") if c else None

    def from_isrc(self, isrc: str) -> Canon | None:
        c = self.deezer.by_isrc(isrc)
        return _from_candidate(self._prefer_explicit(c), "deezer") if c else None

    def from_spotify_url(self, url: str) -> Canon | None:
        """No API key needed: the public track page carries og:title / og:description."""
        m = re.search(r"open\.spotify\.com/(?:intl-\w+/)?track/([A-Za-z0-9]+)", url)
        if not m:
            return None
        try:
            r = self.api.http.get(f"https://open.spotify.com/track/{m.group(1)}")
        except Exception:
            return None
        meta = dict(re.findall(r'<meta\s+(?:property|name)="(og:[a-z:]+)"\s+content="([^"]*)"', r.text))
        title = unescape(meta.get("og:title", ""))
        # "Artist · Album · Song · 2021"
        desc = [unescape(x).strip() for x in meta.get("og:description", "").split("·")]
        if not title or not desc:
            return None
        canon = self.from_text(f"{desc[0]} - {title}")
        if canon:
            canon.source = "spotify"
        return canon


# ---- Exportify CSV --------------------------------------------------------------------------------
def _col(row: dict[str, str], *names: str) -> str:
    low = {k.strip().lower(): v for k, v in row.items() if k}
    for n in names:
        if n in low and low[n]:
            return low[n].strip()
    return ""


def read_exportify(text: str) -> list[Canon]:
    """Exportify CSV rows -> canons (ISRC/duration/explicit straight from Spotify)."""
    out = []
    for row in csv.DictReader(io.StringIO(text.lstrip("﻿"))):
        title = _col(row, "track name", "name", "title")
        if not title:
            continue
        artists = [a.strip() for a in re.split(r",(?! )|;", _col(row, "artist name(s)", "artist name", "artists", "artist")) if a.strip()]
        dur = _col(row, "duration (ms)", "track duration (ms)", "duration_ms")
        explicit = _col(row, "explicit").lower()
        year = _col(row, "album release date", "release date")[:4]
        out.append(Canon(
            title=title, artists=artists, duration_ms=int(float(dur)) if dur else 0,
            isrc=_col(row, "isrc") or None, explicit=explicit == "true" if explicit else None,
            album=_col(row, "album name", "album") or None, year=int(year) if year.isdigit() else None,
            source="csv", extra={"uri": _col(row, "track uri", "spotify uri", "uri")},
        ))
    return out
