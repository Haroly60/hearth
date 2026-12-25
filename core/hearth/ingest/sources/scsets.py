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
    # just released: the picture comes a few minutes after the songs
    if hit and time.time() - hit[0] < (_TTL if hit[1].get("artwork_url") else 60):
        return hit[1]
    if set_id < 0:  # a single upload shown as a release (one_card)
        pl = _one_set(-set_id)
    else:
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


def art_of(set_id: int) -> dict:
    """The release's picture as it is now: an artist may change it after the release, and the old address dies."""
    if set_id < 0:
        c = card(_one_set(-set_id))
    else:
        c = card(api(f"playlists/{set_id}"))
    _SETS.pop(set_id, None)
    return {"cover": c["cover"], "cover_small": c["cover_small"]}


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
    return one_of_each(out)[:limit]


SAME_MS = 5000  # a re-upload has a little silence more or less


def one_of_each(cards: list[dict]) -> list[dict]:
    """One row per recording: somebody else's upload of the same song (same name, artist and length) goes, the
    artist's own stays, else the first one (owner 2026-12-22: Big Baby Tape «4x4» twice). A named version (slowed, remix, live)
    or another length is another recording."""
    from ...library.dedup import _title_key, name_key
    from ...library.tags import split_artists

    seen: dict[tuple[str, str], list[int]] = {}
    out = []
    # the artist's own upload is the one to keep, wherever SoundCloud put it
    for c in sorted(cards, key=lambda c: name_key(c["uploader"]) not in {name_key(a) for a in c["artists"]}):
        keys = [(_title_key(c["title"]), name_key(c["artists"][0]) if c["artists"] else "")]
        m = re.split(r"\s+[-–—]\s+", c["title"], maxsplit=1)
        if len(m) == 2 and (named := split_artists(m[0])):  # a repost page signs itself as the artist: «Artist - Title»
            keys.append((_title_key(m[1]), name_key(named[0])))
        if any(abs(ms - c["duration_ms"]) <= SAME_MS for k in keys for ms in seen.get(k, [])):
            continue
        for k in keys:
            seen.setdefault(k, []).append(c["duration_ms"])
        out.append(c)
    keep = {id(c) for c in out}
    return [c for c in cards if id(c) in keep]


def track_card(t: dict) -> dict:
    owner = (t.get("user") or {}).get("username", "")
    title, artists = t.get("title") or "", track_artists(t, owner)
    m = re.split(r"\s+[-–—]\s+", title, maxsplit=1)
    if len(m) == 2:
        from ...library.dedup import name_key
        from ...library.tags import split_artists

        named = split_artists(re.sub(r"\s+\+\s+", ", ", m[0]))  # «OSA + LOVV66 + ANIKV - НАВСЕГДА»
        # «Artist - Title»; with the artist given separately, only when the part before the dash names them
        # («SCALLY MILANO & Big Baby Tape — Ауф» on Big Baby Tape's account), not a title that has a dash in it
        if not (t.get("publisher_metadata") or {}).get("artist") or {name_key(a) for a in named} & {name_key(a) for a in [*artists, owner]}:
            artists, title = named or artists, m[1]
    return {"id": t["id"], "title": title, "artists": artists, "uploader": owner, "duration_ms": int(t.get("duration") or 0),
            "cover": _art(t.get("artwork_url") or (t.get("user") or {}).get("avatar_url"), "t300x300"),
            "url": t.get("permalink_url"), "plays": t.get("playback_count"), "date": date_of(t)}


# ---------------------------------------------------------------- an artist's own uploads («Новые релизы»)

ONE = "single"  # a single upload shown as a release: its card id is -track id (a set id is positive)


def users(q: str, limit: int = 10) -> list[dict]:
    return [u for u in api("search/users", {"q": q, "limit": limit}).get("collection") or [] if u.get("kind") == "user"]


def uploads(uid: int, limit: int = 50) -> list[dict]:
    """The account's own tracks (no reposts), newest first."""
    return [t for t in api(f"users/{uid}/tracks", {"limit": limit}).get("collection") or [] if t.get("kind") == "track"]


def sets_of(uid: int, limit: int = 20) -> list[dict]:
    """Its albums / EPs / singles (sets marked as releases; not playlists of other people's tracks)."""
    return [p for p in api(f"users/{uid}/albums", {"limit": limit}).get("collection") or [] if p.get("kind") == "playlist"]


def date_of(x: dict) -> str:
    return (x.get("release_date") or x.get("display_date") or x.get("created_at") or "")[:10]


def playable(t: dict) -> bool:
    """A whole song: not a 30 s Go+ snippet, not an hour-long mix."""
    return 30_000 <= (t.get("duration") or 0) <= 15 * 60_000 and t.get("policy") != "SNIP"


def one_card(t: dict) -> dict:
    """A single upload as a release card; the album page opens it through get_set(-id)."""
    c = track_card(t)
    return {"deezer_id": -t["id"], "source": "soundcloud", "title": c["title"], "artist": ", ".join(c["artists"]),
            "cover": _art(t.get("artwork_url") or (t.get("user") or {}).get("avatar_url")), "cover_small": c["cover"],
            "release_date": date_of(t) or None, "record_type": ONE, "nb_tracks": 1, "explicit": None, "url": c["url"]}


def _one_set(track_id: int) -> dict:
    t = api(f"tracks/{track_id}")
    if not t or t.get("kind") != "track":
        raise LookupError("track not found")
    c = track_card(t)
    return {"id": -track_id, "kind": "playlist", "title": c["title"], "user": t.get("user") or {},
            "artwork_url": t.get("artwork_url"), "release_date": t.get("release_date"), "display_date": t.get("display_date"),
            "created_at": t.get("created_at"), "set_type": ONE, "track_count": 1, "tracks": [t],
            "permalink_url": t.get("permalink_url")}
