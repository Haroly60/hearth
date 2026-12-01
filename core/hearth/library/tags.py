"""Read tags and embedded artwork (mutagen). Files are never written here."""

from __future__ import annotations

import base64
import re
from dataclasses import dataclass, field
from pathlib import Path

_SPLIT = re.compile(r"\s*(?:/|;|,|&|\bfeat\.?|\bft\.?|\bfeaturing|\s[xх×]\s)\s*", re.IGNORECASE)
_FEAT_IN_TITLE = re.compile(r"[\(\[]\s*(?:feat\.?|ft\.?|featuring|при уч\.?)\s+([^\)\]]+)[\)\]]", re.IGNORECASE)
_JUNK = re.compile(
    r"\s*[\(\[]\s*(?:[\w.-]+\.(?:fm|ru|com|net|org|me|cc)|official\s+(?:audio|video)|lyrics?|audio)\s*[\)\]]",
    re.IGNORECASE,
)
_BARE_FEAT = re.compile(r"\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$|\s+/\s*(\S.*)$", re.IGNORECASE)
_PROD = re.compile(r"\s*[\(\[]\s*prod\.?(?:\s+by)?\s+[^\)\]]*[\)\]]", re.IGNORECASE)


def split_artists(value: str | list[str] | None) -> list[str]:
    if not value:
        return []
    parts = value if isinstance(value, list) else [value]
    out: list[str] = []
    for p in parts:
        for a in _SPLIT.split(p):
            a = a.strip(" .-")
            if a and a.lower() not in {x.lower() for x in out}:
                out.append(a)
    return out


def clean_title(title: str) -> tuple[str, list[str]]:
    """Strip site junk / producer credits; pull "(feat. X)" out as extra artists."""
    feats: list[str] = []
    m = _FEAT_IN_TITLE.search(title)
    if m:
        feats = split_artists(m.group(1))
        title = title[: m.start()] + title[m.end():]
    title = _JUNK.sub("", title)
    title = _PROD.sub("", title)
    m = _BARE_FEAT.search(title)  # "Track 10 ft. miitsu", "Track 12 /LUV3MEMORE"
    if m:
        feats += split_artists(m.group(1) or m.group(2))
        title = title[: m.start()]
    return re.sub(r"\s{2,}", " ", title).strip(" -"), feats


def strip_artist_prefix(title: str, artists: list[str]) -> str:
    """'GONE-Fludd-ПЛОХАЯ' with artist 'GONE.Fludd' -> 'ПЛОХАЯ' (filenames used as titles by rip sites)."""
    def key(x: str) -> str:
        return re.sub(r"[\W_]+", "", x.lower())

    for a in artists:
        ka = key(a)
        if not ka:
            continue
        acc = ""
        for i, ch in enumerate(title):
            if re.match(r"[\W_]", ch):
                continue
            acc += ch.lower()
            if acc == ka:
                rest = title[i + 1:]
                if re.match(r"^\s*[-–—_.]", rest):
                    rest = re.sub(r"^[\s\-–—_.]+", "", rest)
                    rest = re.sub(r"-prod-by-.*$", "", rest, flags=re.IGNORECASE)
                    return rest.replace("-", " ").strip() if rest.count("-") >= 1 and " " not in rest else rest
                break
            if not ka.startswith(acc):
                break
    return title


def _int(v: str | None) -> int | None:
    if not v:
        return None
    m = re.match(r"\s*(\d+)", str(v))
    return int(m.group(1)) if m else None


@dataclass
class Tags:
    title: str = ""
    artists: list[str] = field(default_factory=list)
    album: str | None = None
    album_artists: list[str] = field(default_factory=list)
    track_no: int | None = None
    disc_no: int | None = None
    year: int | None = None
    genre: str | None = None
    isrc: str | None = None
    lyrics: str | None = None
    picture: bytes | None = None


def _first(m, key: str) -> str | None:
    v = m.get(key) if m is not None else None
    if isinstance(v, list):
        return str(v[0]) if v else None
    return str(v) if v else None


def _picture(raw) -> bytes | None:
    tags = getattr(raw, "tags", None)
    if tags is None:
        return None
    # ID3
    if hasattr(tags, "getall"):
        pics = tags.getall("APIC")
        if pics:
            front = [p for p in pics if p.type == 3]
            return (front or pics)[0].data
    # MP4
    if "covr" in tags:
        return bytes(tags["covr"][0])
    # FLAC
    if getattr(raw, "pictures", None):
        return raw.pictures[0].data
    # Vorbis/Opus
    for key in ("metadata_block_picture", "METADATA_BLOCK_PICTURE"):
        if key in tags:
            try:
                from mutagen.flac import Picture  # lazy: mutagen only when a file is read

                return Picture(base64.b64decode(tags[key][0])).data
            except Exception:
                return None
    return None


def _lyrics(raw) -> str | None:
    tags = getattr(raw, "tags", None)
    if tags is None:
        return None
    if hasattr(tags, "getall"):
        us = tags.getall("USLT")
        return us[0].text if us else None
    for k in ("\xa9lyr", "lyrics", "LYRICS", "unsyncedlyrics"):
        try:
            v = tags[k] if k in tags else None
        except (ValueError, KeyError):  # key not valid for this tag format
            continue
        if v:
            return str(v[0] if isinstance(v, list) else v)
    return None


def read_tags(path: Path) -> Tags:
    t = Tags()
    try:
        import mutagen

        easy = mutagen.File(path, easy=True)
        raw = mutagen.File(path)
    except Exception:
        easy = raw = None
    if easy is not None:
        title = _first(easy, "title") or ""
        t.artists = split_artists(easy.get("artist"))
        t.album = _first(easy, "album")
        t.album_artists = split_artists(easy.get("albumartist"))
        t.track_no = _int(_first(easy, "tracknumber"))
        t.disc_no = _int(_first(easy, "discnumber"))
        t.year = _int(_first(easy, "date") or _first(easy, "originaldate"))
        t.genre = _first(easy, "genre")
        t.isrc = _first(easy, "isrc")
        t.title, feats = clean_title(title)
        for f in feats:
            if f.lower() not in {a.lower() for a in t.artists}:
                t.artists.append(f)
    if raw is not None:
        t.picture = _picture(raw)
        t.lyrics = _lyrics(raw)
    if not t.title or not t.artists:
        _from_filename(path, t)
    t.title = strip_artist_prefix(t.title, t.artists) or t.title
    return t


def _from_filename(path: Path, t: Tags) -> None:
    stem = re.sub(r"^\d{1,3}\s*[-.]\s*", "", path.stem)
    if " - " in stem:
        a, title = stem.split(" - ", 1)
        if not t.artists:
            t.artists = split_artists(a)
        if not t.title:
            t.title, feats = clean_title(title)
            t.artists += [f for f in feats if f not in t.artists]
    elif not t.title:
        t.title, _ = clean_title(stem)
    if not t.artists:
        t.artists = ["Unknown Artist"]
