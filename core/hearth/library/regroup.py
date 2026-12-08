"""Albums split into singles: a track was matched to its single release while the user also has other tracks
of the album it belongs to. Deezer's discography says which album (or EP) a recording is on; when one
contains ≥2 of the user's tracks, the ones sitting in singles are proposed to move there.

Proposals are computed by a background job (network, cached) into reports/album_regroup.json and applied
only when the user confirms in «Проверить» (false positives are worse than misses).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import Album, DedupIgnore, Track
from ..metadata.http import ApiClient
from ..textio import read_json, write_json
from .dedup import _title_key, album_key, name_key

DZ = "https://api.deezer.com"
ALBUM_TYPES = {"album", "ep"}
DUR_TOL_S = 3


@dataclass
class Release:
    id: int
    title: str
    record_type: str
    year: int | None
    cover_url: str | None
    artist: str
    tracks: list[dict] = field(default_factory=list)


def _report_path(app: App):
    return app.cfg.data_dir / "reports" / "album_regroup.json"


def scan(app: App, progress: Callable[[int, int], None] | None = None) -> list[dict]:
    api = ApiClient(app.db, app.cfg.user_agent)
    with app.db.session() as s:
        rows = s.execute(select(Track, Album).outerjoin(Album, Album.id == Track.album_id)
                         .where(Track.user_id == app.user_id, Track.deleted.is_(False),
                                Track.preview.is_(False))).all()
        mine = [(t.id, t.title, t.isrc, t.duration_ms, t.deezer_id, t.album_id,
                 a.deezer_id if a else None, a.title if a else None) for t, a in rows]
        ignored = set(s.scalars(select(DedupIgnore.key).where(DedupIgnore.user_id == app.user_id,
                                                               DedupIgnore.kind == "album", DedupIgnore.value == 1)))
    # Deezer artist ids from the tracks we matched (responses are cached since matching)
    artists: set[int] = set()
    with_dz = [m for m in mine if m[4]]
    for i, m in enumerate(with_dz):
        d = api.get_json(f"{DZ}/track/{m[4]}") or {}
        if (a := d.get("artist")) and a.get("id"):
            artists.add(a["id"])
        if progress and i % 25 == 0:
            progress(i, len(with_dz) + len(artists) * 3)
    by_isrc = {m[2].upper(): m for m in mine if m[2]}
    by_title: dict[str, list] = defaultdict(list)
    for m in mine:
        by_title[_title_key(m[1])].append(m)

    hits: dict[int, tuple[Release, list[tuple[tuple, dict]]]] = {}
    for n, aid in enumerate(sorted(artists)):
        if progress:
            progress(len(with_dz) + n * 3, len(with_dz) + len(artists) * 3)
        disc = api.get_json(f"{DZ}/artist/{aid}/albums", {"limit": 200}) or {}
        for al in disc.get("data") or []:
            if al.get("record_type") not in ALBUM_TYPES or al["id"] in hits:
                continue
            tl = api.get_json(f"{DZ}/album/{al['id']}/tracks", {"limit": 300}) or {}
            found = []
            for tr in tl.get("data") or []:
                m = by_isrc.get((tr.get("isrc") or "").upper())
                if m is None:  # no ISRC in our row: same title and length
                    cands = [x for x in by_title.get(_title_key(tr.get("title") or ""), [])
                             if not x[2] and abs(x[3] / 1000 - (tr.get("duration") or 0)) <= DUR_TOL_S]
                    m = cands[0] if len(cands) == 1 else None
                if m is not None:
                    found.append((m, tr))
            if len(found) >= 2:
                rel = Release(al["id"], al["title"], al["record_type"], _year(al.get("release_date")),
                              al.get("cover_xl"), (tl["data"][0].get("artist") or {}).get("name", ""))
                hits[al["id"]] = (rel, found)
    # a recording on several albums/EPs goes to the one holding most of the user's tracks
    best: dict[str, tuple[Release, dict]] = {}
    for rel, found in sorted(hits.values(), key=lambda h: (-len(h[1]), h[0].year or 9999)):
        for m, tr in found:
            best.setdefault(m[0], (rel, tr))
    groups: dict[int, dict] = {}
    for m in mine:
        if m[0] not in best:
            continue
        rel, tr = best[m[0]]
        if m[6] == rel.id or (m[7] and name_key(m[7]) == name_key(rel.title)):
            continue  # already in that album
        if str(rel.id) in ignored:
            continue
        g = groups.setdefault(rel.id, {"deezer_id": rel.id, "title": rel.title, "artist": rel.artist,
                                       "record_type": rel.record_type, "year": rel.year, "cover_url": rel.cover_url,
                                       "already": 0, "moves": []})
        g["moves"].append({"track_id": m[0], "title": m[1], "from_album": m[7],
                           "track_no": tr.get("track_position"), "disc_no": tr.get("disk_number")})
    for rel, found in hits.values():
        if rel.id in groups:
            groups[rel.id]["already"] = sum(1 for m, _ in found if m[6] == rel.id or
                                            (m[7] and name_key(m[7]) == name_key(rel.title)))
    out = sorted(groups.values(), key=lambda g: (g["artist"].lower(), g["year"] or 0))
    p = _report_path(app)
    p.parent.mkdir(parents=True, exist_ok=True)
    write_json(p, out, indent=1)
    return out


def _year(d: str | None) -> int | None:
    try:
        return int(d[:4]) if d else None
    except ValueError:
        return None


def proposals(app: App) -> list[dict]:
    p = _report_path(app)
    if not p.exists():
        return []
    with app.db.session() as s:
        ignored = set(s.scalars(select(DedupIgnore.key).where(DedupIgnore.user_id == app.user_id,
                                                               DedupIgnore.kind == "album", DedupIgnore.value == 1)))
        live = set(s.scalars(select(Track.id).where(Track.user_id == app.user_id, Track.deleted.is_(False))))
        cur = dict(s.execute(select(Track.id, Album.deezer_id).join(Album, Album.id == Track.album_id)
                             .where(Track.user_id == app.user_id)).all())
    out = []
    for g in read_json(p):
        if str(g["deezer_id"]) in ignored:
            continue
        g["moves"] = [m for m in g["moves"] if m["track_id"] in live and cur.get(m["track_id"]) != g["deezer_id"]]
        if g["moves"]:
            out.append(g)
    return out


def apply(app: App, s: Session, deezer_id: int) -> int:
    """Move the proposed tracks into the album (created with Deezer title, year and cover if needed)."""
    from ..library.covers import store_cover
    from ..library.scanner import find_or_create_album

    g = next((x for x in proposals(app) if x["deezer_id"] == deezer_id), None)
    if g is None:
        return 0
    w = app.writer(s)
    album = s.scalar(select(Album).where(Album.user_id == app.user_id, Album.deezer_id == deezer_id,
                                         Album.deleted.is_(False)))
    if album is None:
        album = find_or_create_album(s, w, app.user_id, g["title"], [g["artist"]] if g["artist"] else [], g["year"])
        w.update(album, deezer_id=deezer_id)
    if not album.cover_file_hash and g.get("cover_url"):
        data = ApiClient(app.db, app.cfg.user_agent).get_bytes(g["cover_url"])
        cov = store_cover(s, w, app.cfg.covers_dir, data, "deezer") if data else None
        if cov:
            w.update(album, cover_file_hash=cov.hash)
    palette = None
    if album.cover_file_hash:
        from ..db.models import Cover

        c = s.get(Cover, album.cover_file_hash)
        palette = c.palette_json if c else None
    old_albums = set()
    for m in g["moves"]:
        t = s.get(Track, m["track_id"])
        if t is None or t.deleted:
            continue
        old_albums.add(t.album_id)
        upd = {"album_id": album.id, "track_no": m["track_no"] or t.track_no, "disc_no": m["disc_no"] or t.disc_no}
        if palette:
            upd["palette_json"] = palette
        w.update(t, **upd)
    s.flush()
    for aid in old_albums - {album.id, None}:
        left = s.scalar(select(Track.id).where(Track.album_id == aid, Track.deleted.is_(False)).limit(1))
        old = s.get(Album, aid)
        if left is None and old is not None and not old.deleted:
            w.delete(old)
    return len(g["moves"])


def back_to_albums(app: App) -> int:
    """Tracks the automatic match took out of their album into a single (until 2026-12-08; matcher._single_of_album):
    the file's own tags name the album, and the library has it with ≥ 2 other tracks of that artist. Nothing is asked
    from the network."""
    from ..db.models import Cover, File
    from .tags import read_tags

    moved = 0
    with app.db.session() as s:
        w = app.writer(s)
        live = (Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False))
        rows = s.execute(select(Track, Album, File).join(Album, Album.id == Track.album_id)
                         .join(File, File.sha256_audio == Track.file_hash).where(*live, Album.deleted.is_(False))).all()
        count: dict[str, int] = defaultdict(int)
        for t, _, _ in rows:
            count[t.album_id] += 1
        albums: dict[tuple[str, str], Album] = {}
        for _, a, _ in sorted(rows, key=lambda r: r[1].id):
            if count[a.id] >= 2 and a.artists_json:
                albums.setdefault((album_key(a.title), name_key(a.artists_json[0])), a)
        for t, single, f in rows:
            if count[single.id] != 1 or t.match_status != "auto" or _title_key(single.title) != _title_key(t.title):
                continue
            path = app.cfg.lib_root / f.path_rel
            if f.deleted or not path.exists():
                continue
            tags = read_tags(path)
            if not tags.album or not t.artists_json or album_key(tags.album) == album_key(single.title):
                continue
            to = albums.get((album_key(tags.album), name_key(t.artists_json[0])))
            if to is None:
                continue
            upd = {"album_id": to.id, "track_no": tags.track_no, "disc_no": tags.disc_no or t.disc_no}
            if to.cover_file_hash and (c := s.get(Cover, to.cover_file_hash)) is not None:
                upd["palette_json"] = c.palette_json
            w.update(t, **upd)
            w.delete(single)
            moved += 1
    return moved
