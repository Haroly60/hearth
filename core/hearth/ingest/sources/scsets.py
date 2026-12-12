"""SoundCloud sets (albums, EPs, mixtapes) through SoundCloud's own web API (2026-12-05: «wenaro — 27mix» exists
only as a SoundCloud set; a track search cannot find it). yt-dlp supplies the public web client id and refreshes it
when SoundCloud rotates it. Read-only, no account. Every failure = nothing found."""

from __future__ import annotations

import re
import threading
import time

_LOCK = threading.Lock()
_IE = None
_SETS: dict[int, tuple[float, dict]] = {}  # set id -> (fetched at, set): the album page and «Слушать» ask often
_TTL = 600
SET_URL = re.compile(r"https?://(?:www\.|m\.)?soundcloud\.com/[^/\s]+/sets/[^/\s?#]+", re.I)


def _ie():
    global _IE
    if _IE is None:
        import yt_dlp

        from .youtube import _quiet_logger

        ydl = yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "logger": _quiet_logger()})
        ie = ydl.get_info_extractor("Soundcloud")
        ie.initialize()
        _IE = ie
    return _IE


def api(path: str, query: dict | None = None) -> dict:
    with _LOCK:
        ie = _ie()
        return ie._call_api(ie._API_V2_BASE + path, "hearth", query=dict(query or {}), note=False) or {}


def _art(url: str | None, size: str = "t500x500") -> str | None:
    return url.replace("-large.", f"-{size}.") if url else None


def card(pl: dict) -> dict:
    """The same shape as a Deezer album card (api/listen.py), source «soundcloud»."""
    rd = pl.get("release_date") or pl.get("display_date") or pl.get("created_at") or ""
    art = pl.get("artwork_url") or next((t.get("artwork_url") for t in pl.get("tracks") or [] if t.get("artwork_url")), None)
    kind = (pl.get("set_type") or "").lower()
    return {"deezer_id": pl.get("id"), "source": "soundcloud", "title": pl.get("title") or "",
            "artist": (pl.get("user") or {}).get("username", ""), "cover": _art(art), "cover_small": _art(art, "t300x300"),
            "release_date": rd[:10] or None, "record_type": kind if kind in ("album", "ep", "single") else "сет",
            "nb_tracks": pl.get("track_count"), "explicit": None, "url": pl.get("permalink_url")}


def search(q: str, limit: int = 8) -> list[dict]:
    """Sets for a text query (albums first, then playlists whose title has the query's words), or the one set a
    pasted link points at."""
    m = SET_URL.search(q)
    if m:
        pl = api("resolve", {"url": m.group(0)})
        return [card(pl)] if pl.get("kind") == "playlist" else []
    words = [w for w in re.findall(r"\w+", q.lower()) if len(w) > 1]
    out: dict[int, dict] = {}
    for path in ("search/albums", "search/playlists"):
        for pl in api(path, {"q": q, "limit": limit}).get("collection") or []:
            hay = f"{pl.get('title', '')} {(pl.get('user') or {}).get('username', '')}".lower()
            if path == "search/playlists" and not pl.get("set_type") and sum(w in hay for w in words) < len(words):
                continue  # someone's mix of other people's tracks: only when it matches the whole query
            out.setdefault(pl["id"], card(pl))
    return list(out.values())[:limit]


def get_set(set_id: int) -> dict:
    """The set with every track's metadata (SoundCloud sends only the first few in full)."""
    hit = _SETS.get(set_id)
    if hit and time.time() - hit[0] < _TTL:
        return hit[1]
    pl = api(f"playlists/{set_id}")
    if not pl or pl.get("kind") != "playlist":
        raise LookupError("set not found")
    tracks = pl.get("tracks") or []
    missing = [t["id"] for t in tracks if not t.get("title")]
    full: dict[int, dict] = {}
    for i in range(0, len(missing), 50):
        got = api("tracks", {"ids": ",".join(map(str, missing[i:i + 50]))})
        for t in got if isinstance(got, list) else []:
            full[t["id"]] = t
    pl["tracks"] = [full.get(t["id"], t) for t in tracks]
    if len(_SETS) >= 20:  # a few sets are open at a time
        _SETS.pop(min(_SETS, key=lambda k: _SETS[k][0]))
    _SETS[set_id] = (time.time(), pl)
    return pl


def track_artists(t: dict, owner: str) -> list[str]:
    """«Artist - Title» uploads name their artists; otherwise the set owner (the track's uploader may be a label)."""
    from ...library.tags import split_artists

    meta = (t.get("publisher_metadata") or {}).get("artist")
    if meta:
        return split_artists(meta)
    return [owner] if owner else [(t.get("user") or {}).get("username", "")]


def search_tracks(q: str, limit: int = 6) -> list[dict]:
    """Single tracks for a text query: covers and songs released only on SoundCloud (2026-12-12: drowsyy «Люби
    меня, Алина», a cover — no catalog has it, so «Поиск» showed nothing and the text search went to «Проверить»).
    Long mixes and snippets are left out."""
    words = [w for w in re.findall(r"\w+", q.lower()) if len(w) > 1]
    out = []
    for t in api("search/tracks", {"q": q, "limit": limit * 2}).get("collection") or []:
        if t.get("kind") != "track" or not 30_000 <= (t.get("duration") or 0) <= 15 * 60_000 or t.get("policy") == "SNIP":
            continue
        owner = (t.get("user") or {}).get("username", "")
        hay = f"{t.get('title', '')} {owner} {(t.get('publisher_metadata') or {}).get('artist') or ''}".lower()
        if sum(w in hay for w in words) < max(1, len(words) - 1):  # most of the query's words
            continue
        out.append(track_card(t))
    ql = q.lower()
    # the asked artist's own upload first (a stable sort keeps SoundCloud's order otherwise)
    out.sort(key=lambda c: not any(a and a.lower() in ql for a in [*c["artists"], c["uploader"]]))
    return out[:limit]


def track_card(t: dict) -> dict:
    owner = (t.get("user") or {}).get("username", "")
    title, artists = t.get("title") or "", track_artists(t, owner)
    m = re.split(r"\s+[-–—]\s+", title, maxsplit=1)
    if len(m) == 2 and not (t.get("publisher_metadata") or {}).get("artist"):
        from ...library.tags import split_artists

        artists, title = split_artists(m[0]) or artists, m[1]
    return {"id": t["id"], "title": title, "artists": artists, "uploader": owner, "duration_ms": int(t.get("duration") or 0),
            "cover": _art(t.get("artwork_url") or (t.get("user") or {}).get("avatar_url"), "t300x300"),
            "url": t.get("permalink_url"), "plays": t.get("playback_count")}
