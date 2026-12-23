"""HTTP client for external APIs: per-host rate limits, retries, and a shared SQLite response cache."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from typing import Any
from urllib.parse import urlencode, urlparse

import httpx

from ..db.models import HttpCache
from ..db.ops import now_ms
from ..db.session import Database

# minimum seconds between requests per host
RATE = {
    "musicbrainz.org": 1.05,       # hard 1 req/s
    "api.deezer.com": 0.11,        # 50 req / 5 s
    "itunes.apple.com": 3.1,       # ~20 req/min
    "lrclib.net": 0.15,
    "api.acoustid.org": 0.34,      # 3 req/s
    "coverartarchive.org": 0.2,
    "music.163.com": 1.0,          # NetEase (unofficial): be gentle
    "genius.com": 0.5,             # the site's own JSON (unofficial): be gentle
}
DAY = 86_400_000


class BadResponse(Exception):
    """The service answered 200 but not with JSON (empty body, an HTML error page, a captive portal…)."""


def _parse(body: str) -> Any:
    try:
        return json.loads(body)
    except ValueError as e:
        raise BadResponse(f"не JSON ({len(body)} байт): {body[:60]!r}") from e


def _busy(data: Any) -> bool:
    """Deezer's «quota» (4) / «service busy» (700) come with 200: not an answer, must not be kept for 30 days."""
    e = data.get("error") if isinstance(data, dict) else None
    return isinstance(e, dict) and e.get("code") in (4, 700)


_NEXT: dict[str, float] = {}
_NEXT_LOCK = threading.Lock()


class ApiClient:
    def __init__(self, db: Database, user_agent: str, ttl_ms: int = 30 * DAY):
        self.db = db
        self.ttl_ms = ttl_ms
        self.missed = 0  # requests that got no answer (an older cached one may have been served instead)
        # English names (Deezer genres came in Swedish by the IP: «Alternativmusik»)
        self.http = httpx.Client(headers={"User-Agent": user_agent, "Accept-Language": "en"}, timeout=20,
                                 follow_redirects=True)
        # per host, for the whole process: there are several clients (the ingest lanes, API handlers) and the
        # limits (MusicBrainz 1 req/s) are the source's, not one client's
        self._next = _NEXT
        self._lock = _NEXT_LOCK

    def _wait(self, host: str) -> None:
        gap = RATE.get(host, 0.2)
        with self._lock:
            now = time.monotonic()
            at = max(now, self._next.get(host, 0))
            self._next[host] = at + gap
        if at > now:
            time.sleep(at - now)

    def get_json(self, url: str, params: dict[str, Any] | None = None, cache: bool = True,
                 max_age_ms: int | None = None, tries: int = 4, timeout: float | None = None,
                 strict: bool = False, headers: dict[str, str] | None = None,
                 keep: Callable[[Any], bool] | None = None) -> Any | None:
        """Returns parsed JSON, or None for 404. Cached (including 404s) for ttl. `max_age_ms`: for lists that grow (an
        artist's releases) — an older answer is asked again, and served only when the service does not answer.
        `tries`/`timeout`: a source that may be cut off (Genius) gives up sooner; `strict`: an answer that is neither
        200 nor 404 (403 from a bot check) raises BadResponse instead of looking like «not found». `keep`: «is this
        answer worth having» — a new answer that is not (404, empty) does not replace a kept one that is: the old
        one is returned (owner 2026-12-22: better old than broken)."""
        if cache and max_age_ms is not None and max_age_ms < self.ttl_ms:
            full = url + ("?" + urlencode(sorted((params or {}).items())) if params else "")
            with self.db.session() as s:
                row = s.get(HttpCache, full)
                aged = row is not None and now_ms() - row.fetched_at >= max_age_ms
                old = row.body if aged and row.status == 200 else None
            if aged:
                try:
                    data = self.get_json(url, params, cache=False)
                except (httpx.HTTPError, BadResponse):
                    data = None
                # Deezer says «quota» with 200 and {"error": …}: not an answer either
                if data is None or isinstance(data, dict) and data.get("error"):
                    return _parse(old) if old else data
                with self.db.session() as s:
                    s.merge(HttpCache(key=full, status=200, body=json.dumps(data, ensure_ascii=False), fetched_at=now_ms()))
                return data
        full = url + ("?" + urlencode(sorted((params or {}).items())) if params else "")
        if cache:
            with self.db.session() as s:
                row = s.get(HttpCache, full)
                if row and now_ms() - row.fetched_at < self.ttl_ms:
                    if row.status != 200:
                        return None
                    try:
                        if not _busy(kept := _parse(row.body)):
                            return kept
                    except BadResponse:
                        pass
                    s.delete(row)  # a broken body or «quota» cached before these checks: fetch it again
        host = urlparse(url).hostname or ""
        last_exc: Exception | None = None
        for attempt in range(tries):
            self._wait(host)
            try:
                r = self.http.get(full, headers=headers, timeout=timeout if timeout is not None else httpx.USE_CLIENT_DEFAULT)
            except httpx.HTTPError as e:
                last_exc = e
                time.sleep(1.5 * (attempt + 1))
                continue
            if r.status_code in (429, 503) or r.status_code >= 500:
                time.sleep(float(r.headers.get("Retry-After", 2 * (attempt + 1))))
                continue
            if strict and r.status_code not in (200, 404):
                raise BadResponse(f"HTTP {r.status_code}")
            body = r.text if r.status_code == 200 else ""
            data = None
            if r.status_code == 200:
                try:
                    data = _parse(body)  # check before caching: a bad body must not stick for 30 days
                except BadResponse as e:
                    last_exc = e
                    time.sleep(1.5 * (attempt + 1))
                    continue
                if _busy(data):
                    time.sleep(1.5 * (attempt + 1))
                    continue
            if keep is not None and (r.status_code == 404 or not keep(data)):
                found, old = self.cached_json(url, params)
                if found and old is not None and keep(old):
                    return old
            if r.status_code in (200, 404) and cache:
                with self.db.session() as s:
                    s.merge(HttpCache(key=full, status=r.status_code, body=body, fetched_at=now_ms()))
            return data
        self.missed += 1
        if last_exc:
            raise last_exc
        return None

    def cached_json(self, url: str, params: dict[str, Any] | None = None) -> tuple[bool, Any | None]:
        """(found, data) from the cache whatever its age — for a source that does not answer right now."""
        full = url + ("?" + urlencode(sorted((params or {}).items())) if params else "")
        with self.db.session() as s:
            row = s.get(HttpCache, full)
            if row is None:
                return False, None
            if row.status != 200:
                return True, None
            try:
                return True, _parse(row.body)
            except BadResponse:
                return False, None

    def post_form_json(self, url: str, data: dict[str, str], cache_key: str) -> Any | None:
        """POST (for long payloads like fingerprints), cached under an explicit key."""
        with self.db.session() as s:
            row = s.get(HttpCache, cache_key)
            if row and now_ms() - row.fetched_at < self.ttl_ms and row.status == 200:
                try:
                    return _parse(row.body)
                except BadResponse:
                    s.delete(row)
        host = urlparse(url).hostname or ""
        for attempt in range(3):
            self._wait(host)
            r = self.http.post(url, data=data)
            if r.status_code in (429, 503) or r.status_code >= 500:
                time.sleep(2 * (attempt + 1))
                continue
            if r.status_code == 200:
                data = _parse(r.text)
                with self.db.session() as s:
                    s.merge(HttpCache(key=cache_key, status=200, body=r.text, fetched_at=now_ms()))
                return data
            return None
        return None

    def get_bytes(self, url: str, timeout: float | None = None) -> bytes | None:
        host = urlparse(url).hostname or ""
        self._wait(host)
        try:
            r = self.http.get(url, timeout=timeout if timeout is not None else httpx.USE_CLIENT_DEFAULT)
        except httpx.HTTPError:
            return None
        return r.content if r.status_code == 200 else None


CACHE_MAX_BYTES = 24 * 1_048_576  # response bodies; over it the oldest go (down to 80 %)
VACUUM_FREE_BYTES = 8 * 1_048_576  # free pages after pruning worth giving back to the disk


def prune_cache(db: Database, ttl_ms: int = 30 * DAY, max_bytes: int = CACHE_MAX_BYTES) -> tuple[int, int]:
    """Drop expired responses (they are never served again: get_json refetches past the ttl) and keep the
    cache under `max_bytes`, oldest first. Returns (rows, body bytes) removed. The cache is only a speed-up:
    anything removed is simply asked again (within the rate limits)."""
    from sqlalchemy import delete, func, select

    removed_rows = removed_bytes = 0
    with db.session() as s:
        old = HttpCache.fetched_at < now_ms() - ttl_ms
        removed_bytes += s.scalar(select(func.coalesce(func.sum(func.length(HttpCache.body)), 0)).where(old)) or 0
        removed_rows += s.execute(delete(HttpCache).where(old)).rowcount or 0
        total = s.scalar(select(func.coalesce(func.sum(func.length(HttpCache.body)), 0))) or 0
        if total > max_bytes:
            goal = total - int(max_bytes * 0.8)
            drop: list[str] = []
            for key, size in s.execute(select(HttpCache.key, func.length(HttpCache.body)).order_by(HttpCache.fetched_at)):
                if goal <= 0:
                    break
                drop.append(key)
                goal -= size or 0
                removed_bytes += size or 0
            for i in range(0, len(drop), 500):
                removed_rows += s.execute(delete(HttpCache).where(HttpCache.key.in_(drop[i:i + 500]))).rowcount or 0
    return removed_rows, removed_bytes


def compact_if_worth(db: Database, min_free: int = VACUUM_FREE_BYTES) -> bool:
    """VACUUM when deletions left at least `min_free` of empty pages (SQLite never shrinks the file by itself)."""
    from sqlalchemy import text

    with db.engine.connect().execution_options(isolation_level="AUTOCOMMIT") as c:  # VACUUM: no transaction
        free = c.execute(text("PRAGMA freelist_count")).scalar() * c.execute(text("PRAGMA page_size")).scalar()
        if free < min_free:
            return False
        c.execute(text("VACUUM"))
        c.execute(text("PRAGMA wal_checkpoint(TRUNCATE)"))
    return True
