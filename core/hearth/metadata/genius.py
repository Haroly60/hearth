"""Genius (owner 2026-12-21): the artist's description, links, photo and header picture; plain lyrics where LRCLIB
and NetEase have none. Through the site's own JSON (genius.com/api/…) — the one its pages use: no key, so nobody
has to connect anything (the official api.genius.com wants a token per app). Unofficial: every call may fail, and
a failure only means «nothing from Genius».

Strict, as everywhere: a wrong artist or a wrong song is worse than none. An artist counts only with the same
name (name_key); among namesakes the one with a song the library has wins. A song counts only with the same title
(without brackets) and one of the track's artists among its artists; lyrics only when Genius marks them complete.
"""

from __future__ import annotations

import html
import re
from html.parser import HTMLParser

from ..library.dedup import _title_key, name_key
from .http import ApiClient

BASE = "https://genius.com/api"
_BRACKETS = re.compile(r"\s*[(\[][^)\]]*[)\]]")


def _bare(title: str) -> str:
    return _title_key(_BRACKETS.sub("", title)) or _title_key(title)


def _hits(d: dict | None) -> list[dict]:
    return [h.get("result") or {} for s in ((d or {}).get("response") or {}).get("sections") or [] for h in s.get("hits") or []]


class _Text(HTMLParser):
    """Text of the elements marked `attr`, <br> as a new line, without the parts marked
    data-exclude-from-selection (the «N Contributors … Lyrics» header inside the container)."""

    def __init__(self, attr: str):
        super().__init__(convert_charrefs=True)
        self.attr, self.depth, self.skip, self.out = attr, 0, 0, []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if self.depth:
            if tag in ("br",):
                if not self.skip:
                    self.out.append("\n")
                return
            if tag in ("img", "hr", "input", "meta", "link"):
                return
            self.depth += 1
            if self.skip or a.get("data-exclude-from-selection") == "true":
                self.skip += 1
        elif a.get(self.attr) == "true":
            self.depth = 1
            if self.out:
                self.out.append("\n\n")

    def handle_endtag(self, tag):
        if not self.depth or tag in ("br", "img", "hr", "input", "meta", "link"):
            return
        self.depth -= 1
        if self.skip:
            self.skip -= 1

    def handle_data(self, data):
        if self.depth and not self.skip:
            self.out.append(data)


def lyrics_from_page(page: str) -> str:
    p = _Text("data-lyrics-container")
    p.feed(page)
    text = "".join(p.out)
    lines = [ln.strip() for ln in text.replace("\u2005", " ").replace("\u205f", " ").replace("\u200b", "").splitlines()]
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    return re.sub(r"^\[(?:Текст песни|Lyrics)[^\]]*\]\s*", "", text)  # the page's own heading, not the song


def _bio(desc_html: str) -> tuple[list[str], list[dict]]:
    """The description's paragraphs up to the first rule (after it Genius pages keep a discography link and the
    artist's socials), and its outside links as {label, url}."""
    head = re.split(r"<hr\s*/?>", desc_html or "", maxsplit=1)[0]
    paras = []
    for p in re.findall(r"<p>(.*?)</p>", head, flags=re.S):
        t = html.unescape(re.sub(r"<br\s*/?>", "\n", p))
        t = re.sub(r"<[^>]+>", "", t).replace("\u200b", "").strip()
        if t:
            paras.append(t)
    links = []
    for url, label in re.findall(r'<a href="(https?://[^"]+)"[^>]*>(.*?)</a>', desc_html or "", flags=re.S):
        label = html.unescape(re.sub(r"<[^>]+>", "", label)).replace("\u200b", "").strip()
        if "genius.com" not in url and label and len(links) < 8:
            links.append({"label": label, "url": html.unescape(url)})
    return paras, links


class Genius:
    def __init__(self, api: ApiClient):
        self.api = api

    def artist(self, name: str, titles: list[str] | None = None, cache: bool = True) -> dict | None:
        key = name_key(name)
        same = [a for a in _hits(self.api.get_json(f"{BASE}/search/artist", {"q": name}, cache=cache))
                if name_key(a.get("name", "")) == key]
        aid = same[0]["id"] if len(same) == 1 else None
        if len(same) > 1 or not same:  # namesakes (or a spelling Genius lists differently): a library song decides
            for t in (titles or [])[:3]:
                for s in _hits(self.api.get_json(f"{BASE}/search/song", {"q": f"{name} {_BRACKETS.sub('', t)}"}, cache=cache)):
                    pa = s.get("primary_artist") or {}
                    if _bare(s.get("title", "")) == _bare(t) and name_key(pa.get("name", "")) == key:
                        aid = pa.get("id")
                        break
                if aid:
                    break
        if not aid:
            return None
        a = ((self.api.get_json(f"{BASE}/artists/{aid}", {"text_format": "html"}, cache=cache) or {}).get("response") or {}).get("artist") or {}
        if not a:
            return None
        bio, links = _bio(((a.get("description") or {}).get("html")) or "")
        pic = a.get("image_url") or ""
        head = a.get("header_image_url") or ""
        return {"id": a.get("id"), "name": a.get("name"), "url": a.get("url"), "bio": bio, "links": links,
                "image": None if "default_avatar" in pic else pic or None,
                "header": None if not head or head == pic or "default_avatar" in head else head,
                "aliases": [x for x in a.get("alternate_names") or [] if x][:12]}

    def song(self, title: str, artists: list[str], cache: bool = True) -> dict | None:
        keys = {name_key(a) for a in artists if a}
        tk = _bare(title)
        q = f"{artists[0] if artists else ''} {_BRACKETS.sub('', title)}".strip()
        for s in _hits(self.api.get_json(f"{BASE}/search/song", {"q": q}, cache=cache)):
            names = {name_key(s.get("primary_artist", {}).get("name", ""))} | {
                name_key(x) for x in re.split(r",|&| feat\.? | ft\.? | x | и ", s.get("artist_names") or "")}
            if _bare(s.get("title", "")) == tk and keys & names:
                return s
        return None

    def lyrics(self, title: str, artists: list[str], cache: bool = True) -> dict | None:
        """{plainLyrics, source: genius, id} or None."""
        s = self.song(title, artists, cache=cache)
        if not s or s.get("instrumental") or s.get("lyrics_state") != "complete" or not s.get("url"):
            return None
        data = self.api.get_bytes(s["url"])  # the page (~300 KB) is not cached: its text is kept in lyrics
        text = lyrics_from_page(data.decode("utf-8", "replace")) if data else ""
        if not text or len(text) < 20:
            return None
        return {"plainLyrics": text, "source": "genius", "id": s.get("id")}
