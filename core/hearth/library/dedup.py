"""Duplicate artists ("Lxner" / "LXNER") and duplicate tracks (same recording imported from several files).

Nothing is merged automatically: groups are proposed in «Проверить», the user confirms. A confirmed artist merge
leaves an alias ("заметка": Lxner = LXNER) that every later write of artist names goes through, so imports,
matching and ingest keep the chosen spelling.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db.models import (
    Album,
    ArtistAlias,
    DedupIgnore,
    Favorite,
    File,
    Like,
    Lyrics,
    PlayEvent,
    PlaylistItem,
    Track,
    TrackOrder,
)
from ..db.ops import Writer, now_ms

# tracks whose durations differ more than this are different edits (radio cut, sped up...), never duplicates
TRACK_DUR_TOL_MS = 3000


def name_key(name: str) -> str:
    """Case, punctuation and spacing-insensitive key: "Superior.Cat.Proteus" == "SUPERIOR CAT PROTEUS"."""
    s = unicodedata.normalize("NFKC", name).casefold().replace("ё", "е")
    return "".join(ch for ch in s if ch.isalnum())


def load_aliases(s: Session, user_id: str) -> dict[str, str]:
    return dict(s.execute(select(ArtistAlias.key, ArtistAlias.name)
                          .where(ArtistAlias.user_id == user_id, ArtistAlias.value == 1)).all())


def canon_artists(s: Session, user_id: str, names: list[str], aliases: dict[str, str] | None = None) -> list[str]:
    """Apply aliases and drop repeats ("drowsyy, Hariki, drowsyy" -> "drowsyy, Hariki"), keeping order."""
    if aliases is None:
        aliases = load_aliases(s, user_id)
    out: list[str] = []
    seen: set[str] = set()
    for n in names:
        n = n.strip()
        k = name_key(n)
        if not n:
            continue
        if not k:  # only punctuation/emoji: keep as is
            k = n
        if k in seen:
            continue
        seen.add(k)
        out.append(aliases.get(k, n))
    return out


# ---------------------------------------------------------------- artists

def _ignored(s: Session, user_id: str, kind: str) -> set[str]:
    return set(s.scalars(select(DedupIgnore.key).where(DedupIgnore.user_id == user_id, DedupIgnore.kind == kind,
                                                       DedupIgnore.value == 1)))


def artist_groups(s: Session, user_id: str) -> list[dict]:
    """Names that differ only in case/punctuation. Only spellings that downloaded tracks actually carry
    are offered (an album-artist-only spelling is not a choice; merging still rewrites it).
    Suggested spelling = the one metadata sources use most (matched tracks count triple), then the most frequent."""
    weight: dict[str, Counter] = defaultdict(Counter)
    count: dict[str, Counter] = defaultdict(Counter)
    for artists, status in s.execute(select(Track.artists_json, Track.match_status)
                                     .where(Track.user_id == user_id, Track.deleted.is_(False),
                                            Track.preview.is_(False))):
        for n in artists or []:
            k = name_key(n)
            if k:
                count[k][n] += 1
                weight[k][n] += 3 if status in ("auto", "manual") else 1
    ignored = _ignored(s, user_id, "artist")
    out = []
    for k, c in count.items():
        if len(c) < 2 or k in ignored:
            continue
        variants = sorted(c, key=lambda n: (-weight[k][n], -c[n], n))
        out.append({"key": k, "suggested": variants[0],
                    "variants": [{"name": n, "count": c[n]} for n in variants]})
    out.sort(key=lambda g: -sum(v["count"] for v in g["variants"]))
    return out


def merge_artists(s: Session, w: Writer, user_id: str, key: str, name: str) -> int:
    """Write every spelling of `key` as `name`; remember the alias. Returns the number of changed rows."""
    if name_key(name) != key:
        raise ValueError("name does not belong to this group")
    variants: set[str] = set()
    for t in s.scalars(select(Track).where(Track.user_id == user_id, Track.deleted.is_(False))):
        variants.update(n for n in t.artists_json or [] if name_key(n) == key)
    for a in s.scalars(select(Album).where(Album.user_id == user_id, Album.deleted.is_(False))):
        variants.update(n for n in a.artists_json or [] if name_key(n) == key)
    old = s.get(ArtistAlias, (user_id, key))
    seen = sorted((variants | set(old.variants_json if old else [])) - {name})
    w.upsert(ArtistAlias, {"user_id": user_id, "key": key}, name=name, variants_json=seen, value=1, added_at=now_ms())
    s.flush()
    aliases = load_aliases(s, user_id)
    changed = 0
    for cls in (Track, Album):
        for obj in s.scalars(select(cls).where(cls.user_id == user_id, cls.deleted.is_(False))):
            if not any(name_key(n) == key for n in obj.artists_json or []):
                continue
            new = canon_artists(s, user_id, list(obj.artists_json), aliases)
            if new != obj.artists_json:
                w.update(obj, artists_json=new)
                changed += 1
    # favourites are keyed by the lower-cased name: move "superior.cat.proteus" to "superior cat proteus"
    target = name.strip().lower()
    for f in s.scalars(select(Favorite).where(Favorite.user_id == user_id, Favorite.kind == "artist",
                                              Favorite.value == 1)):
        if name_key(f.key) == key and f.key != target:
            w.upsert(Favorite, {"user_id": user_id, "kind": "artist", "key": target}, name=name, value=1,
                     added_at=f.added_at)
            w.update(f, value=0)
        elif f.key == target and f.name != name:
            w.update(f, name=name)
    return changed


def list_aliases(s: Session, user_id: str) -> list[dict]:
    rows = s.scalars(select(ArtistAlias).where(ArtistAlias.user_id == user_id, ArtistAlias.value == 1)
                     .order_by(ArtistAlias.name))
    return [{"key": a.key, "name": a.name, "variants": a.variants_json or []} for a in rows]


def ignore(s: Session, w: Writer, user_id: str, kind: str, key: str) -> None:
    w.upsert(DedupIgnore, {"user_id": user_id, "kind": kind, "key": key}, value=1)


# ---------------------------------------------------------------- tracks

_CODEC_EFFICIENCY = {"opus": 2.0, "aac": 1.4, "m4a": 1.4, "vorbis": 1.5, "ogg": 1.5}


def file_quality(f: File | None) -> float:
    """Comparable quality score: lossless first, then bitrate adjusted for codec efficiency (opus 96k ≈ mp3 192k)."""
    if f is None:
        return -1
    if f.lossless:
        return 1e9 + (f.sample_rate or 0)
    eff = _CODEC_EFFICIENCY.get((f.codec or "").lower(), _CODEC_EFFICIENCY.get(f.format, 1.0))
    return (f.bitrate or 0) * eff


_FEAT_RE = re.compile(r"\s*[(\[](feat|ft|with|prod)\.?\s[^)\]]*[)\]]|\s+[-–—]\s*prod(\.\s*(by\s)?|\s+by\s)[^()\[\]]+$", re.I)  # «FUCK YEAH - prod. diklor»


def _title_key(title: str) -> str:
    return name_key(_FEAT_RE.sub("", title)) or name_key(title)


def track_groups(s: Session, user_id: str) -> list[dict]:
    """Same title + same primary artist + duration within 3 s (and no conflicting ISRC) = one recording."""
    aliases = load_aliases(s, user_id)
    rows = s.execute(select(Track, File, Album.title).outerjoin(File, File.sha256_audio == Track.file_hash)
                     .outerjoin(Album, Album.id == Track.album_id)
                     .where(Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False))).all()
    likes = dict(s.execute(select(Like.track_id, Like.value).where(Like.user_id == user_id)).all())
    buckets: dict[tuple, list] = defaultdict(list)
    for t, f, album in rows:
        artists = canon_artists(s, user_id, list(t.artists_json or []), aliases)
        buckets[(_title_key(t.title), name_key(artists[0]) if artists else "")].append((t, f, album))
    ignored = _ignored(s, user_id, "track")
    out = []
    for items in buckets.values():
        if len(items) < 2:
            continue
        items.sort(key=lambda r: r[0].duration_ms)
        cluster = [items[0]]
        for r in items[1:] + [None]:
            if r is not None and r[0].duration_ms - cluster[-1][0].duration_ms <= TRACK_DUR_TOL_MS:
                cluster.append(r)
                continue
            out.extend(_split_by_isrc(cluster))
            cluster = [r]
    groups = []
    for cl in out:
        ids = sorted(t.id for t, _, _ in cl)
        if len(ids) < 2 or ",".join(ids) in ignored:
            continue
        ranked = sorted(cl, key=lambda r: (-file_quality(r[1]), r[0].match_status not in ("auto", "manual"),
                                           r[0].added_at))
        groups.append({
            "key": ",".join(ids), "keep": ranked[0][0].id,
            "tracks": [{"id": t.id, "title": t.title, "artists": t.artists_json, "album": album,
                        "duration_ms": t.duration_ms, "format": f.format if f else None,
                        "bitrate": f.bitrate if f else None, "lossless": bool(f and f.lossless),
                        "path": f.path_rel if f else None, "liked": likes.get(t.id, 0),
                        "match_status": t.match_status} for t, f, album in ranked],
        })
    groups.sort(key=lambda g: (g["tracks"][0]["artists"][:1], g["tracks"][0]["title"].lower()))
    return groups


def same_song(s: Session, user_id: str, title: str, artists: list[str], duration_ms: int, isrc: str | None,
              deezer_id: str | None, has_file) -> str | None:
    """The library track that is this very recording, before anything is downloaded (the rule of track_groups: title +
    primary artist + length, no other ISRC; or the same ISRC / Deezer id). A track whose file is gone (`has_file`) does
    not count: the user is getting it back."""
    return song_finder(s, user_id, has_file)(title, artists, duration_ms, isrc, deezer_id)


def song_finder(s: Session, user_id: str, has_file) -> Callable[[str, list[str], int, str | None, str | None], str | None]:
    """same_song for a list: the library is read once."""
    aliases = load_aliases(s, user_id)

    def key(title: str, artists: list[str]) -> tuple[str, str]:
        a = canon_artists(s, user_id, list(artists or []), aliases)
        return _title_key(title), name_key(a[0]) if a else ""

    by: dict[tuple, list] = defaultdict(list)
    for t, f in s.execute(select(Track, File).join(File, File.sha256_audio == Track.file_hash)
                          .where(Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False))):
        if t.isrc:
            by["isrc:", t.isrc.upper()].append((t, f))
        if t.deezer_id:
            by["deezer:", str(t.deezer_id)].append((t, f))
        if (k := key(t.title, t.artists_json))[1]:
            by[k].append((t, f))

    def find(title: str, artists: list[str], duration_ms: int, isrc: str | None, deezer_id: str | None) -> str | None:
        me, code = key(title, artists), (isrc or "").upper()
        for k, named in ((("isrc:", code), False), (("deezer:", str(deezer_id or "")), False), (me, True)):
            for t, f in by.get(k, ()) if k[1] else ():
                # the same id with another length: a wrong match or a cut file, not this recording
                if duration_ms and t.duration_ms and abs(t.duration_ms - duration_ms) > TRACK_DUR_TOL_MS:
                    continue
                if named and code and t.isrc:  # another ISRC: another recording
                    continue
                if has_file(f):
                    return t.id
        return None
    return find


def _split_by_isrc(cluster: list) -> list[list]:
    """Two different ISRCs in one cluster = different recordings (album vs single mix); split by ISRC,
    rows without ISRC join the biggest ISRC group only if there is exactly one ISRC."""
    by: dict[str | None, list] = defaultdict(list)
    for r in cluster:
        by[(r[0].isrc or "").upper() or None].append(r)
    known = [k for k in by if k]
    if len(known) <= 1:
        return [cluster]
    return [by[k] for k in known]


def merge_tracks(s: Session, w: Writer, user_id: str, keep_id: str, drop_ids: list[str]) -> None:
    """Fold `drop_ids` into `keep_id`: likes, playlist entries, listening history and lyrics move over,
    the dropped tracks are tombstoned. Audio files stay on disk (immutable, maybe shared with other users)."""
    keep = s.get(Track, keep_id)
    if keep is None or keep.user_id != user_id or keep.deleted:
        raise ValueError("keep track not found")
    for did in drop_ids:
        d = s.get(Track, did)
        if d is None or d.user_id != user_id or d.deleted or d.id == keep.id:
            continue
        for scope in ("library", "liked"):  # the place in the user's own order
            do, ko = (s.get(TrackOrder, (user_id, scope, x)) for x in (d.id, keep.id))
            if do is not None and ko is None:
                w.upsert(TrackOrder, {"user_id": user_id, "scope": scope, "track_id": keep.id}, position_key=do.position_key)
        dl = s.get(Like, (user_id, d.id))
        kl = s.get(Like, (user_id, keep.id))
        if dl is not None and dl.value and not (kl and kl.value):
            w.upsert(Like, {"user_id": user_id, "track_id": keep.id}, value=dl.value, hlc=dl.hlc)
        for it in s.scalars(select(PlaylistItem).where(PlaylistItem.track_id == d.id, PlaylistItem.deleted.is_(False))):
            dup = s.scalar(select(PlaylistItem.id).where(PlaylistItem.playlist_id == it.playlist_id,
                                                         PlaylistItem.track_id == keep.id,
                                                         PlaylistItem.deleted.is_(False)).limit(1))
            if dup:
                w.delete(it)
            else:
                w.update(it, track_id=keep.id)
        for ev in s.scalars(select(PlayEvent).where(PlayEvent.track_id == d.id)):
            w.update(ev, track_id=keep.id)
        kly, dly = s.get(Lyrics, keep.id), s.get(Lyrics, d.id)
        rank = {"word_synced": 3, "synced": 2, "plain": 1}
        if dly is not None and rank.get(dly.kind, 0) > rank.get(kly.kind if kly else "none", 0):
            w.upsert(Lyrics, {"track_id": keep.id}, kind=dly.kind, source=dly.source, lrc_text=dly.lrc_text,
                     offset_ms=dly.offset_ms)
        for field in ("isrc", "deezer_id", "genre", "explicit"):
            if getattr(keep, field) is None and getattr(d, field) is not None:
                w.update(keep, **{field: getattr(d, field)})
        old_album = d.album_id
        w.update(d, merged_into=keep.id)  # before the tombstone: other devices apply it without asking
        w.delete(d)
        if old_album and old_album != keep.album_id:
            s.flush()
            left = s.scalar(select(Track.id).where(Track.album_id == old_album, Track.deleted.is_(False)).limit(1))
            alb = s.get(Album, old_album)
            if left is None and alb is not None and not alb.deleted:
                w.delete(alb)


def artist_covers(s: Session, user_id: str) -> dict[str, str]:
    """Artist picture = the most common cover among the artist's SOLO tracks (album tracks included);
    only if there are none, among all tracks they appear on. Keyed by name_key."""
    solo: dict[str, Counter] = defaultdict(Counter)
    anyc: dict[str, Counter] = defaultdict(Counter)
    for artists, cover in s.execute(select(Track.artists_json, Album.cover_file_hash)
                                    .join(Album, Album.id == Track.album_id)
                                    .where(Track.user_id == user_id, Track.deleted.is_(False),
                                           Album.cover_file_hash.is_not(None))):
        keys = list(dict.fromkeys(k for k in map(name_key, artists or []) if k))
        for k in keys:
            anyc[k][cover] += 1
            if len(keys) == 1:
                solo[k][cover] += 1
    return {k: (solo[k] or c).most_common(1)[0][0] for k, c in anyc.items()}


# ---------------------------------------------------------------- albums with the same name

_RELEASE_SUFFIX = re.compile(r"\s*(?:[-–—]\s*(?:ep|single|сингл)|[(\[](?:ep|single|сингл|deluxe(?: edition)?)[)\]])\s*$", re.I)


def bare_title(title: str) -> str:
    """«00 Pools - EP» → «00 Pools»"""
    return _RELEASE_SUFFIX.sub("", title).strip() or title


def album_key(title: str) -> str:
    """"melancholia 2 - EP" == "Melancholia 2" == "melancholia 2 (Single)"."""
    return name_key(bare_title(title)) or name_key(title)


def release_kind(title: str, tracks: int, last_no: int | None) -> str:
    """single / ep / album, by what the library itself knows. One track is not yet a single: the store names the release
    («00 Pools - EP»), or the track stands 4th on it (owner 2026-12-20)."""
    if (m := _RELEASE_SUFFIX.search(title)) and "deluxe" not in m.group(0).lower():
        return "ep" if "ep" in m.group(0).lower() else "single"
    return "album" if tracks > 1 or (last_no or 0) > 1 else "single"


def album_groups(s: Session, user_id: str) -> list[dict]:
    """Albums named the same (ignoring case, punctuation, "- EP"/"- Single") that share an artist."""
    count: Counter = Counter()
    artists: dict[str, set[str]] = defaultdict(set)
    for aid, arts in s.execute(select(Track.album_id, Track.artists_json).where(
            Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False), Track.album_id.is_not(None))):
        count[aid] += 1
        artists[aid] |= {k for k in map(name_key, (arts or [])[:2]) if k}
    albums = [a for a in s.scalars(select(Album).where(Album.user_id == user_id, Album.deleted.is_(False)))
              if count[a.id]]
    by_title: dict[str, list[Album]] = defaultdict(list)
    for a in albums:
        artists[a.id] |= {k for k in map(name_key, a.artists_json or []) if k}
        by_title[album_key(a.title)].append(a)
    ignored = _ignored(s, user_id, "album_name")
    out = []
    for key, group in by_title.items():
        if len(group) < 2:
            continue
        # split into clusters that share an artist ("Intro" by two different artists stays apart)
        clusters: list[list[Album]] = []
        for a in group:
            hit = next((c for c in clusters if any(artists[a.id] & artists[b.id] for b in c)), None)
            (hit.append(a) if hit else clusters.append([a]))
        for c in clusters:
            if len(c) < 2:
                continue
            gkey = key + ":" + ",".join(sorted(a.id for a in c))
            if gkey in ignored:
                continue
            c.sort(key=lambda a: (-count[a.id], a.deezer_id is None, a.cover_file_hash is None, a.id))
            out.append({"key": gkey, "target": c[0].id,
                        "albums": [{"id": a.id, "title": a.title, "artists": a.artists_json, "year": a.year,
                                    "cover": a.cover_file_hash, "tracks": count[a.id]} for a in c]})
    out.sort(key=lambda g: g["albums"][0]["title"].lower())
    return out


def merge_albums(s: Session, w: Writer, user_id: str, target_id: str, other_ids: list[str]) -> int:
    target = s.get(Album, target_id)
    if target is None or target.user_id != user_id or target.deleted:
        raise ValueError("target album not found")
    moved = 0
    for oid in other_ids:
        other = s.get(Album, oid)
        if other is None or other.user_id != user_id or other.deleted or oid == target_id:
            continue
        for t in s.scalars(select(Track).where(Track.album_id == oid, Track.deleted.is_(False))):
            upd = {"album_id": target_id}
            if target.cover_file_hash and t.palette_json is None:
                from ..db.models import Cover

                c = s.get(Cover, target.cover_file_hash)
                if c is not None:
                    upd["palette_json"] = c.palette_json
            w.update(t, **upd)
            moved += 1
        for field in ("year", "cover_file_hash", "deezer_id"):
            if getattr(target, field) is None and getattr(other, field) is not None:
                w.update(target, **{field: getattr(other, field)})
        w.delete(other)
    return moved


def merge_same_albums(app) -> int:
    """Albums that are certainly one: the same title (any letter case) and the same first artist, both in the
    library. Left by the SQLite lower() bug in find_or_create_album (fixed 2026-12-05). Merged into the oldest id,
    so devices that run this on their own reach the same result. Returns the number of albums merged away."""
    merged = 0
    with app.db.session() as s:
        real = {a for (a,) in s.execute(select(Track.album_id).where(
            Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False))) if a}
        groups: dict[tuple[str, str], list[Album]] = defaultdict(list)
        for a in s.scalars(select(Album).where(Album.user_id == app.user_id, Album.deleted.is_(False),
                                               Album.id.in_(list(real)))):
            groups[(a.title.casefold(), name_key(a.artists_json[0]) if a.artists_json else "")].append(a)
        w = app.writer(s)
        for group in groups.values():
            if len(group) < 2:
                continue
            group.sort(key=lambda a: a.id)  # UUIDv7: the oldest first
            merge_albums(s, w, app.user_id, group[0].id, [a.id for a in group[1:]])
            merged += len(group) - 1
    return merged
