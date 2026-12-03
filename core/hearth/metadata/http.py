"""HTTP client for external APIs: per-host rate limits, retries, and a shared SQLite response cache."""

from __future__ import annotations

import json
import threading
import time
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
    "ws.audioscrobbler.com": 0.2,
    "music.163.com": 1.0,          # NetEase (unofficial): be gentle
}
DAY = 86_400_000


class BadResponse(Exception):
    """The service answered 200 but not with JSON (empty body, an HTML error page, a captive portal…)."""


def _parse(body: str) -> Any:
    try:
        return json.loads(body)
    except ValueError as e:
        raise BadResponse(f"не JSON ({len(body)} байт): {body[:60]!r}") from e


class ApiClient:
    def __init__(self, db: Database, user_agent: str, ttl_ms: int = 30 * DAY):
        self.db = db
        self.ttl_ms = ttl_ms
        self.http = httpx.Client(headers={"User-Agent": user_agent}, timeout=20, follow_redirects=True)
        self._next: dict[str, float] = {}
        self._lock = threading.Lock()

    def _wait(self, host: str) -> None:
        gap = RATE.get(host, 0.2)
        with self._lock:
            now = time.monotonic()
            at = max(now, self._next.get(host, 0))
            self._next[host] = at + gap
        if at > now:
            time.sleep(at - now)

    def get_json(self, url: str, params: dict[str, Any] | None = None, cache: bool = True) -> Any | None:
        """Returns parsed JSON, or None for 404. Cached (including 404s) for ttl."""
        full = url + ("?" + urlencode(sorted((params or {}).items())) if params else "")
        if cache:
            with self.db.session() as s:
                row = s.get(HttpCache, full)
                if row and now_ms() - row.fetched_at < self.ttl_ms:
                    if row.status != 200:
                        return None
                    try:
                        return _parse(row.body)
                    except BadResponse:
                        s.delete(row)  # a broken body cached before this check: fetch it again
        host = urlparse(url).hostname or ""
        last_exc: Exception | None = None
        for attempt in range(4):
            self._wait(host)
            try:
                r = self.http.get(full)
            except httpx.HTTPError as e:
                last_exc = e
                time.sleep(1.5 * (attempt + 1))
                continue
            if r.status_code in (429, 503) or r.status_code >= 500:
                time.sleep(float(r.headers.get("Retry-After", 2 * (attempt + 1))))
                continue
            body = r.text if r.status_code == 200 else ""
            data = None
            if r.status_code == 200:
                try:
                    data = _parse(body)  # check before caching: a bad body must not stick for 30 days
                except BadResponse as e:
                    last_exc = e
                    time.sleep(1.5 * (attempt + 1))
                    continue
            if r.status_code in (200, 404) and cache:
                with self.db.session() as s:
                    s.merge(HttpCache(key=full, status=r.status_code, body=body, fetched_at=now_ms()))
            return data
        if last_exc:
            raise last_exc
        return None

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

    def get_bytes(self, url: str) -> bytes | None:
        host = urlparse(url).hostname or ""
        self._wait(host)
        try:
            r = self.http.get(url)
        except httpx.HTTPError:
            return None
        return r.content if r.status_code == 200 else None
