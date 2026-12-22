"""Genius (owner 2026-12-21): the artist's description, links, photo and header picture; plain lyrics where LRCLIB
and NetEase have none. Through the site's own JSON (genius.com/api/…) — the one its pages use: no key, so nobody
has to connect anything (the official api.genius.com wants a token per app). Unofficial: every call may fail, and
a failure only means «nothing from Genius».

Cut off (owner 2026-12-21, Windows: 12 minutes and nothing): a request that gets no answer marks Genius down for
DOWN_S, and every call meanwhile fails at once with GeniusDown — so a page never waits on it, and `status()` says why.

Strict, as everywhere: a wrong artist or a wrong song is worse than none. An artist counts only with the same
name (name_key); among namesakes the one with a song the library has wins. A song counts only with the same title
(without brackets) and one of the track's artists among its artists; lyrics only when Genius marks them complete.
"""

from __future__ import annotations

import html
import re
import threading
import time
from html.parser import HTMLParser

import httpx

from ..library.dedup import _title_key, name_key
from .http import ApiClient, BadResponse

BASE = "https://genius.com/api"
CACHE_PREFIXES = ("https://genius.com/api/", "https://api.genius.com/")  # what devices of one owner share
OFFICIAL = "https://api.genius.com"  # with the user's own key (Settings): the bot check of the site is not in its way
DOWN_S = 600
TIMEOUT_S = 6
_down = {"until": 0.0, "why": "", "failed": False}
_down_lock = threading.Lock()


class GeniusDown(Exception):
    """Genius did not answer a moment ago: not asked again for a while (not a «not found»)."""


def _why(e: Exception) -> str:
    if isinstance(e, httpx.TimeoutException):
        return "не отвечает (истекло время ожидания)"
    if isinstance(e, httpx.ConnectError):
        return "не удаётся подключиться (сайт недоступен из этой сети?)"
    if isinstance(e, BadResponse) and str(e).startswith("HTTP 401"):
        return "не принял ключ (HTTP 401): нужен Client Access Token"
    if isinstance(e, BadResponse) and str(e).startswith("HTTP 403"):
        return "отказал в доступе (HTTP 403, проверка «не робот»)"
    if isinstance(e, BadResponse) and str(e).startswith("HTTP "):
        return f"ошибка сервера ({e})"
    if isinstance(e, BadResponse):
        return "ответил не данными, а страницей (проверка «не робот»?)"
    return f"ошибка сети ({type(e).__name__})"


def status() -> dict | None:
    """None: Genius answers (or was not asked yet); else why not and for how many more seconds it is left alone."""
    with _down_lock:
        left = _down["until"] - time.monotonic()
        return {"down": _down["why"], "retry_in": int(left)} if left > 0 else None


def mark_down(e: Exception) -> None:
    with _down_lock:
        _down.update(until=time.monotonic() + DOWN_S, why=_why(e), failed=True)


def failed() -> bool:
    """The last request to Genius got no answer (kept after the pause, until one succeeds): the key is worth offering."""
    with _down_lock:
        return bool(_down["failed"])


def reset() -> None:
    with _down_lock:
        _down.update(until=0.0, why="", failed=False)


def for_app(app, api: ApiClient) -> Genius:
    return Genius(api, (app.cfg.genius_token or "").strip() or None)


def real_pic(url: str | None) -> str | None:
    """A picture somebody uploaded: Genius fills an empty place with its own grey one (default_avatar…, and since
    2026-12 default_cover_image.png for artists too, owner 2026-12-22)."""
    return url if url and "/default_" not in url else None


_BRACKETS = re.compile(r"\s*[(\[][^)\]]*[)\]]")


def _bare(title: str) -> str:
    return _title_key(_BRACKETS.sub("", title)) or _title_key(title)


def _keys(name: str) -> set[str]:
    """Keys a Genius name answers to: Genius writes many Russian artists with the Latin spelling in brackets
    («Пошлая Молли (Poshlaya Molly)», owner 2026-12-22: no photo or description for her) — the name, the name
    without the brackets and each bracketed spelling."""
    out = {name_key(name), name_key(_BRACKETS.sub("", name))}
    out |= {name_key(m) for m in re.findall(r"[(\[]([^)\]]*)[)\]]", name)}
    return out - {""}


_CYR = re.compile(r"[А-Яа-яЁё]")
_OTHER_VERSION = re.compile(r"[(\[][^)\]]*\b(remix|ремикс|edit|sped|speed|slowed|nightcore|mashup|bootleg|live)\b", re.I)
_KEEP_BRACKET = re.compile(r"^\s*[(\[]\s*(feat|ft|prod|with|remix|edit|version|live|acoustic|sped|slowed|demo)\b", re.I)


def clean_name(name: str) -> str:
    """Genius writes a Russian name with its Latin spelling or translation in brackets: «Спать с тобой (Sleep with
    You)», «Пошлая Молли (Poshlaya Molly)» — the name without them (feat / prod / remix brackets stay)."""
    if not _CYR.search(_BRACKETS.sub("", name)):
        return name.strip()
    out = name
    for m in re.finditer(r"\s*[(\[][^)\]]*[)\]]", name):
        part = m.group(0)
        if not _CYR.search(part) and not _KEEP_BRACKET.match(part):
            out = out.replace(part, "", 1)
    return re.sub(r"\s{2,}", " ", out).strip() or name.strip()


def useful(d) -> bool:
    """An answer worth keeping: search hits, an artist or a song. An empty one (a refusal dressed as «nothing»)
    never replaces a kept useful one — not on this device, not from another (owner 2026-12-22)."""
    r = (d or {}).get("response") if isinstance(d, dict) else None
    if not isinstance(r, dict):
        return False
    return bool(_hits(d) or r.get("artist") or r.get("song"))


def _hits(d: dict | None) -> list[dict]:
    """Search results: the site groups them in sections, the official API has one list."""
    r = (d or {}).get("response") or {}
    return [h.get("result") or {} for s in (r.get("sections") or [{"hits": r.get("hits") or []}]) for h in s.get("hits") or []]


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
    """`token`: the user's own key — then the official API (search is songs only there: the artist comes from their
    hits); without it the site's JSON."""

    def __init__(self, api: ApiClient, token: str | None = None):
        self.api = api
        self.token = token

    def _get(self, path: str, params: dict | None = None, cache: bool = True, check: bool = False):
        url, headers = (f"{OFFICIAL}{path}", {"Authorization": f"Bearer {self.token}"}) if self.token else (f"{BASE}{path}", None)
        if not check and (st := status()) is not None:
            # cut off: what was asked before (here or on another device of the owner, see sync) still counts
            if cache and not self.token:
                found, data = self.api.cached_json(url, params)
                if found:
                    return data
            raise GeniusDown(st["down"])
        try:
            data = self.api.get_json(url, params, cache=cache, tries=1, timeout=TIMEOUT_S, strict=True, headers=headers,
                                     keep=useful if cache else None)
        except (httpx.HTTPError, BadResponse) as e:
            mark_down(e)
            if cache and not check:  # an old answer (past the month) beats none
                found, data = self.api.cached_json(url, params)
                if found:
                    return data
            raise GeniusDown(_why(e)) from e
        with _down_lock:
            _down["failed"] = False
        return data

    def _songs(self, q: str, cache: bool) -> list[dict]:
        return _hits(self._get("/search" if self.token else "/search/song", {"q": q}, cache))

    def _artists(self, name: str, cache: bool) -> list[dict]:
        if not self.token:
            return _hits(self._get("/search/artist", {"q": name}, cache))
        seen: dict = {}
        for r in self._songs(name, cache):
            pa = r.get("primary_artist") or {}
            if pa.get("id"):
                seen.setdefault(pa["id"], pa)
        return list(seen.values())

    def check(self) -> None:
        """One live request (no cache, past a pause): raises GeniusDown with why, or marks Genius as answering."""
        self._get("/search" if self.token else "/search/song", {"q": "Genius"}, cache=False, check=True)
        with _down_lock:
            _down.update(until=0.0, why="", failed=False)

    def artist(self, name: str, titles: list[str] | None = None, cache: bool = True) -> dict | None:
        key = name_key(name)
        same = [a for a in self._artists(name, cache)
                if key in _keys(a.get("name", ""))]
        aid = same[0]["id"] if len(same) == 1 else None
        if len(same) > 1 or not same:  # namesakes (or a spelling Genius lists differently): a library song decides
            for t in (titles or [])[:3]:
                for s in self._songs(f"{name} {_BRACKETS.sub('', t)}", cache):
                    pa = s.get("primary_artist") or {}
                    if _bare(s.get("title", "")) == _bare(t) and key in _keys(pa.get("name", "")):
                        aid = pa.get("id")
                        break
                if aid:
                    break
        if not aid:
            return None
        a = ((self._get(f"/artists/{aid}", {"text_format": "html"}, cache) or {}).get("response") or {}).get("artist") or {}
        if not a:
            return None
        bio, links = _bio(((a.get("description") or {}).get("html")) or "")
        pic = real_pic(a.get("image_url"))
        head = real_pic(a.get("header_image_url"))
        return {"id": a.get("id"), "name": a.get("name"), "url": a.get("url"), "bio": bio, "links": links,
                "image": pic,
                "header": None if head == pic else head,
                "aliases": [x for x in a.get("alternate_names") or [] if x][:12]}

    def song(self, title: str, artists: list[str], cache: bool = True) -> dict | None:
        keys = {name_key(a) for a in artists if a}
        tk = _bare(title)
        q = f"{artists[0] if artists else ''} {_BRACKETS.sub('', title)}".strip()
        for s in self._songs(q, cache):
            names = _keys(s.get("primary_artist", {}).get("name", "")) | {
                k for x in re.split(r",|&| feat\.? | ft\.? | x | и ", s.get("artist_names") or "") for k in _keys(x)}
            if _bare(s.get("title", "")) == tk and keys & names:
                return s
        return None

    def cover(self, title: str, artists: list[str], album: str | None = None) -> str | None:
        """Cover address for a release nothing else has one for (owner 2026-12-22). Stricter than song(): the first
        artist must be on the song (by the second one it found another band's «теперь тишина»); a cover for an album
        only from that very album; a remix / sped up version does not get the original's picture."""
        if not title.strip() or not artists or _OTHER_VERSION.search(title):
            return None
        s = self.song(title, artists[:1])
        if not s:
            return None
        if album and _bare(album) != _bare(title):
            alb = (self.song_full(s["id"]) or {}).get("album") or {}
            return real_pic(alb.get("cover_art_url")) if _bare(alb.get("name") or "") == _bare(album) else None
        return real_pic(s.get("song_art_image_url"))

    def search_songs(self, q: str, cache: bool = True) -> list[dict]:
        """Songs for a typed query (Поиск, when no store has the song)."""
        return self._songs(q, cache)

    def song_full(self, song_id: int, cache: bool = True) -> dict | None:
        """/songs/{id}: the song with its album and release date."""
        return ((self._get(f"/songs/{song_id}", None, cache) or {}).get("response") or {}).get("song")

    def lyrics(self, title: str, artists: list[str], cache: bool = True) -> dict | None:
        """{plainLyrics, source: genius, id} or None."""
        s = self.song(title, artists, cache=cache)
        if not s or s.get("instrumental") or s.get("lyrics_state") != "complete" or not s.get("url"):
            return None
        data = self.api.get_bytes(s["url"], timeout=TIMEOUT_S * 2)  # the page (~300 KB) is not cached: its text is kept in lyrics
        text = lyrics_from_page(data.decode("utf-8", "replace")) if data else ""
        if not text or len(text) < 20:
            return None
        return {"plainLyrics": text, "source": "genius", "id": s.get("id")}
