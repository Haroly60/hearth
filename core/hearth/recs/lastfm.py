"""Last.fm for «Поток» (optional, owner 2026-12-08): «people who listen to this song also listen to…». Deezer knows similar
artists, Last.fm similar songs. Needs the user's own free key (connected in «Поток» → «Подробности»). Sent: the artist
and the title of a few songs that went well in the wave, and the key. No account, no listening history.

A song from there is looked up on Deezer (exact artist and title) and goes the usual way of a find. Any trouble with
Last.fm is silent: «Поток» goes on with Deezer alone."""

from __future__ import annotations

import logging
import re
from collections import Counter

import httpx

from ..context import App
from ..library.dedup import _title_key, name_key
from ..metadata.http import ApiClient
from . import graph as G

log = logging.getLogger("hearth.recs")
URL = "https://ws.audioscrobbler.com/2.0/"
SONGS = 4  # of the session, asked per refill
SIMILAR = 30
LOOKUPS = 24  # Deezer searches per refill
KEY = re.compile(r"[0-9a-f]{32}")


def check(app: App, key: str) -> str | None:
    """None = the key works; else what to tell the user."""
    if not KEY.fullmatch(key):
        return "Это не похоже на ключ: в нём 32 символа, цифры и буквы a–f. Нужен «API key», а не «Shared secret»."
    try:
        r = httpx.get(URL, params={"method": "chart.gettopartists", "limit": 1, "api_key": key, "format": "json"},
                      headers={"User-Agent": app.cfg.user_agent}, timeout=15)
        d = r.json()
    except (httpx.HTTPError, ValueError):
        return "Last.fm не отвечает. Проверь интернет и попробуй ещё раз."
    err = d.get("error") if isinstance(d, dict) else None
    if err in (10, 26):  # invalid / suspended
        return "Last.fm не принял ключ. Скопируй «API key» ещё раз целиком."
    return None if r.status_code == 200 and not err else "Last.fm сейчас не отвечает как надо. Попробуй позже."


def similar(api: ApiClient, key: str, artist: str, title: str) -> list[tuple[str, str, float]]:
    """[(artist, title, match 0..1)], the closest first."""
    d = api.get_json(URL, {"method": "track.getsimilar", "artist": artist, "track": title, "autocorrect": 1, "limit": SIMILAR,
                           "api_key": key, "format": "json"}) or {}
    rows = (d.get("similartracks") or {}).get("track") or []
    out = []
    for r in rows if isinstance(rows, list) else [rows]:
        a, t = (r.get("artist") or {}).get("name"), r.get("name")
        if a and t:
            out.append((a, t, float(r.get("match") or 0)))
    return out


def candidates(app: App, liked: list[str], graph, taste, api: ApiClient | None = None) -> list[dict]:
    """Songs near those that went well (`liked`, the newest last), not in the library; like engine.centre_candidates."""
    from .engine import _in_library_index, _is_original

    key = app.cfg.lastfm_key
    songs = [t for tid in reversed(liked) if (t := taste.tracks.get(tid)) and t.names][:SONGS]
    if not key or not songs:
        return []
    api = api or graph.api
    isrcs, dz, titles = _in_library_index(taste)
    found: dict[tuple[str, str], tuple[float, str, str, str]] = {}
    for t in songs:
        for a, title, match in similar(api, key, t.names[0], t.title):
            k = (_title_key(title), name_key(a))
            if k in titles or taste.artist_score(k[1]) < -0.3 or taste.tired_of(k[1]):
                continue
            if k not in found or found[k][0] < match:
                found[k] = (match, a, title, t.artists[0])
    out: list[dict] = []
    edges: list[tuple[str, str, float]] = []
    per_artist: Counter = Counter()
    asked = 0
    for k, (match, a, title, near) in sorted(found.items(), key=lambda x: -x[1][0]):
        if asked >= LOOKUPS:
            break
        if per_artist[k[1]] >= 2:
            continue
        asked += 1
        for tr in graph.get("/search", q=f'artist:"{a}" track:"{title}"', limit=5).get("data") or []:
            if (_title_key(tr.get("title", "")), name_key((tr.get("artist") or {}).get("name", ""))) != k or not _is_original(tr) \
                    or not tr.get("readable", True) or tr.get("id") in dz or (tr.get("isrc") or "").upper() in isrcs:
                continue
            per_artist[k[1]] += 1
            edges.append((near, k[1], 0.45 + 0.45 * min(1.0, match)))  # «next to» the song's artist: the wave can pick it
            out.append({"deezer_id": tr["id"], "title": tr["title"], "artist": tr["artist"]["name"],
                        "album": (tr.get("album") or {}).get("title"), "duration_ms": (tr.get("duration") or 0) * 1000,
                        "isrc": tr.get("isrc"), "explicit": tr.get("explicit_lyrics"), "preview": tr.get("preview")})
            break
    G.add_edges(app, edges)
    return out
