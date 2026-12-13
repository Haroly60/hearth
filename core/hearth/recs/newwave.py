"""«Волна по новинкам» (owner 2026-12-05): the tracks of «Новые релизы» (your artists, last two months, not in the
library) as a wave. The releases come from reports/new_releases.json (api/listen.refresh_new, daily); their
tracklists are cached Deezer requests. New tracks reach the player through the «Поток» cache like any wave
(fill_buffer(only=NEW)); one already in the library may play too. No two tracks of one release in a row; the
newest releases and the most-loved artists first."""

from __future__ import annotations

import math
import random
import threading

from ..context import App
from ..library.dedup import _title_key, name_key
from ..textio import read_json

NEW = "@new"  # the «only» key of this wave (FlowService.only, fill_buffer)
_memo: dict = {"key": None, "tracks": {}}
_lock = threading.Lock()


def is_new_seed(seed: dict | None) -> bool:
    return bool(seed and seed.get("kind") == "new")


def release_tracks(app: App) -> dict[int, dict]:
    """Deezer track id -> {release, date, title, artist, album, duration_ms, explicit, preview, isrc}."""
    path = app.cfg.data_dir / "reports" / "new_releases.json"
    try:
        key = path.stat().st_mtime
    except OSError:
        return {}
    with _lock:
        if _memo["key"] == key:
            return _memo["tracks"]
        from ..api.listen import DZ, _api
        from ..metadata.sources import dz_album_tracks

        try:
            items = read_json(path).get("items") or []
        except (OSError, ValueError):
            items = []
        api = _api(app)
        out: dict[int, dict] = {}
        for r in items:
            if r.get("source") == "soundcloud":  # a SoundCloud release: its id is not a Deezer album's
                continue
            d = api.get_json(f"{DZ}/album/{r['deezer_id']}") or {}
            for tr in dz_album_tracks(api, d):
                if not tr.get("id") or not tr.get("readable", True):
                    continue
                out[tr["id"]] = {"release": r["deezer_id"], "date": r.get("release_date") or "",
                                 "title": tr.get("title", ""), "artist": (tr.get("artist") or {}).get("name", ""),
                                 "album": d.get("title"), "duration_ms": (tr.get("duration") or 0) * 1000,
                                 "explicit": tr.get("explicit_lyrics"), "preview": tr.get("preview"),
                                 "isrc": tr.get("isrc"), "score": r.get("score") or 0}
        _memo.update(key=key, tracks=out)
        return out


def candidates(app: App, limit: int = 40) -> list[dict]:
    """For the cache: round-robin over the releases (newest first), what the library does not have yet."""
    from ..library.hidden import hidden_dz
    from .engine import _in_library_index, load_taste

    hidden = hidden_dz(app)
    tracks = {k: v for k, v in release_tracks(app).items() if v["release"] not in hidden}
    with app.db.session() as s:
        taste = load_taste(s, app.user_id)
    isrcs, dz, titles = _in_library_index(taste)
    by_release: dict[int, list[tuple[int, dict]]] = {}
    for tid, t in tracks.items():
        if (t.get("isrc") or "").upper() in isrcs or tid in dz or (_title_key(t["title"]), name_key(t["artist"])) in titles:
            continue
        by_release.setdefault(t["release"], []).append((tid, t))
    order = sorted(by_release, key=lambda r: by_release[r][0][1]["date"], reverse=True)
    out: list[dict] = []
    while len(out) < limit and any(by_release[r] for r in order):
        for r in order:
            if by_release[r]:
                tid, t = by_release[r].pop(0)
                out.append({"deezer_id": tid, **{k: t[k] for k in ("title", "artist", "album", "duration_ms",
                                                                    "explicit", "preview", "isrc")}})
    return out[:limit]


def batch(app: App, taste, sess, excl: set[str], n: int, rng: random.Random) -> list[str]:
    """The next portion: tracks of the new releases we have (cache or library)."""
    from .engine import song_key

    tracks = release_tracks(app)
    rows = [(t, tracks[t.deezer_id]) for t in taste.tracks.values()
            if t.deezer_id in tracks and t.id not in excl and t.liked >= 0]
    songs = {song_key(t.title, t.artists[0]) for tid in sess.recent[-50:] if (t := taste.tracks.get(tid))}
    last = next((tracks[t.deezer_id]["release"] for tid in reversed(sess.recent)
                 if (t := taste.tracks.get(tid)) and t.deezer_id in tracks), None)

    def weight(row) -> float:
        t, info = row
        return (0.5 * math.tanh(taste.artist_score(t.artists[0]) if t.artists else 0) + 0.3 * (t.liked > 0)
                + 0.2 * (info["date"] >= max(i["date"] for i in tracks.values())) - 0.15 * (not t.preview))

    out: list[str] = []
    for _ in range(n):
        fresh = [r for r in rows if song_key(r[0].title, r[0].artists[0]) not in songs]
        ok = [r for r in fresh if r[1]["release"] != last]
        # a release with half of what is left goes now, or its tracks would end up back to back
        left: dict = {}
        for r in fresh:
            left[r[1]["release"]] = left.get(r[1]["release"], 0) + 1
        big = max((k for k in left if k != last), key=lambda k: left[k], default=None)
        if big is not None and left[big] * 2 >= len(fresh):
            ok = [r for r in ok if r[1]["release"] == big]
        ok = ok or fresh
        if not ok:
            break
        ok.sort(key=weight, reverse=True)
        top = ok[:20]
        mx = weight(top[0])
        pick = rng.choices(top, [math.exp((weight(r) - mx) / 0.5) for r in top])[0]
        out.append(pick[0].id)
        songs.add(song_key(pick[0].title, pick[0].artists[0]))
        last = pick[1]["release"]
        rows.remove(pick)
    sess.centre = {}
    return out
