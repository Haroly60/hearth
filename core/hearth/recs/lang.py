"""What language a track is sung in (owner 2026-12-23: a wave «by» somebody keeps the language): by its lyrics, else by the title.
«uk» and «ru» differ by letters the other alphabet does not have; Latin letters are one group (English mostly)."""

from __future__ import annotations

import re
from collections import Counter

from sqlalchemy import select

from ..context import App
from ..db.models import Lyrics

_TAG = re.compile(r"\[[^\]]*\]")
_mem: dict[str, tuple[str, str | None]] = {}  # track id -> (source of the lyrics, language)
MIN_LETTERS = 40


def of_text(text: str, title: bool = False) -> str | None:
    t = _TAG.sub(" ", text).lower()
    cyr, lat = len(re.findall(r"[а-яёіїєґ]", t)), len(re.findall(r"[a-z]", t))
    if cyr + lat < (4 if title else MIN_LETTERS):
        return None
    if cyr <= lat * 0.5:
        return None if title and cyr else "lat"
    uk, ru = len(re.findall(r"[іїєґ]", t)), len(re.findall(r"[ыэъё]", t))
    if title:  # «Кажан» may be either; Russian artists like Latin titles too: a title in Latin letters says nothing
        return "uk" if uk else "ru" if ru else None
    return "uk" if uk > ru and uk > 0.01 * cyr else "ru"


def by_track(app: App, tracks) -> dict[str, str]:
    """Only new lyrics are read: the text of a track does not change its language."""
    with app.db.session() as s:
        have = dict(s.execute(select(Lyrics.track_id, Lyrics.source)).all())
        todo = [i for i, src in have.items() if i in tracks and _mem.get(i, ("", None))[0] != f"{src}"]
        for k in range(0, len(todo), 500):
            for i, src, text in s.execute(select(Lyrics.track_id, Lyrics.source, Lyrics.lrc_text).where(Lyrics.track_id.in_(todo[k:k + 500]))):
                _mem[i] = (f"{src}", of_text(text or ""))
    return {i: x for i, t in tracks.items() if (x := (_mem.get(i) if i in have else None) and _mem[i][1] or of_text(t.title, title=True))}


def by_artist(langs: dict[str, str], tracks) -> dict[str, dict[str, float]]:
    """artist -> language -> share"""
    n: dict[str, Counter] = {}
    for i, x in langs.items():
        if tracks[i].artists:
            n.setdefault(tracks[i].artists[0], Counter())[x] += 1
    return {a: {x: k / sum(c.values()) for x, k in c.items()} for a, c in n.items()}
