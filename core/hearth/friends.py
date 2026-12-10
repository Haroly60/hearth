"""Exchange of tracks with friends (owner 2026-12-06): before searching the internet, ask the devices of people
the user connected by a code. On = this device takes and gives; off = neither.

What a friend can do here: ask «do you have this recording?», take that file, and offer tracks of theirs (gifts.py:
nothing is fetched before a yes). No list of the library, no playlists, likes or statistics, no writing. What a friend sends is checked like any other source (ingest)."""

from __future__ import annotations

import ipaddress
import logging
import re
import secrets
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import gifts, load
from .api.deps import get_app, get_session
from .context import App
from .db.models import Album, File, Friend, Track
from .db.ops import now_ms
from .sync import net

log = logging.getLogger("hearth.friends")
PING_S = 45
SEARCH_S = 2.0  # a friend who does not answer in time is not waited for
MAX_FILE = 600 << 20
CHUNK = 128 << 10


def remember(s: Session, device_id: str, name: str, url: str, cert: str, token: str, in_hash: str) -> None:
    net.cert_fp(cert)  # raises on garbage before anything is stored
    f = s.get(Friend, device_id) or Friend(device_id=device_id, got=0, given=0, created_at=now_ms())
    f.name, f.url, f.cert, f.token, f.in_hash = name, url, cert, token, in_hash
    s.add(f)


# ---------------------------------------------------------------- giving (network side)

net_router = APIRouter(prefix="/friends")


def paused(app: App) -> str | None:
    return app.friends.paused if app.friends is not None else None


def get_friend(authorization: str = Header(""), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")) -> str:
    tok = authorization.removeprefix("Bearer ").strip()
    f = s.scalar(select(Friend).where(Friend.in_hash == net.token_hash(tok))) if tok else None
    if f is None:
        raise HTTPException(401, "unknown friend")
    if not app.cfg.friends_enabled or paused(app):
        raise HTTPException(503, "exchange is off")
    did, f.last_seen_at = f.device_id, now_ms()
    s.commit()  # a file may stream for minutes: no write lock meanwhile
    return did


@net_router.get("/hello")
def hello(friend: str = Depends(get_friend), app: App = Depends(get_app)):
    if app.friends is not None and not app.friends.online.get(friend):
        app.friends.kick()  # it just came online: greet back now, not at the next ping
    return {"name": app.cfg.device_name}


class Want(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    artists: list[str] = Field(min_length=1, max_length=30)
    duration_ms: int = Field(gt=0)


@net_router.post("/search")
def search(body: Want, friend: str = Depends(get_friend), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """≤ 3 files that may be this very recording (the asking side scores and fingerprints them itself)."""
    from .metadata.normalize import artist_coverage, title_sim

    near = s.execute(select(Track, File, Album.title).join(File, File.sha256_audio == Track.file_hash)
                     .outerjoin(Album, Album.id == Track.album_id)
                     .where(Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False),
                            File.duration_ms.between(body.duration_ms - 3000, body.duration_ms + 3000)))
    out = []
    for t, f, album in near:
        if title_sim(t.title, body.title) < 0.85 or artist_coverage(body.artists[:1], list(t.artists_json or [])) < 1:
            continue
        if not (app.cfg.lib_root / f.path_rel).exists():
            continue
        out.append({"sha": f.sha256_audio, "title": t.title, "artists": t.artists_json, "album": album,
                    "duration_ms": f.duration_ms, "ext": f.format, "codec": f.codec, "bitrate": f.bitrate,
                    "lossless": f.lossless, "sample_rate": f.sample_rate, "size": f.size, "isrc": t.isrc,
                    "explicit": t.explicit})
    out.sort(key=lambda x: (not x["lossless"], -(x["bitrate"] or 0)))
    return out[:3]


class Limiter:
    """One speed limit for all uploads together."""

    def __init__(self):
        self._free_at = 0.0
        self._lock = threading.Lock()

    def wait(self, n: int, kb_s: int) -> None:
        if kb_s <= 0:
            return
        with self._lock:
            now = time.monotonic()
            at = max(now, self._free_at)
            self._free_at = at + n / (kb_s * 1024)
        if at > now:
            time.sleep(at - now)


_LIMIT = Limiter()


def in_lan(host: str) -> bool:
    """A home address (Tailscale's 100.64/10 may go through the internet: limited)."""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback


@net_router.get("/file/{sha}")
def file(sha: str, request: Request, friend: str = Depends(get_friend), app: App = Depends(get_app),
         s: Session = Depends(get_session, scope="function")):
    f = s.scalar(select(File).join(Track, Track.file_hash == File.sha256_audio)
                 .where(File.sha256_audio == sha, Track.user_id == app.user_id, Track.deleted.is_(False),
                        Track.preview.is_(False)).limit(1))
    p = app.cfg.lib_root / f.path_rel if f else None
    if p is None or not p.exists():
        raise HTTPException(404)
    free = in_lan(request.client.host if request.client else "")

    def body() -> Iterator[bytes]:
        with p.open("rb") as fh:
            while data := fh.read(CHUNK):
                if not app.cfg.friends_enabled:  # switched off: the running upload stops too
                    raise RuntimeError("exchange switched off")
                _LIMIT.wait(0 if free else len(data), 0 if free else app.cfg.friends_limit_kb)
                yield data
        with app.db.session() as s2:
            if (row := s2.get(Friend, friend)) is not None:
                row.given += 1

    return StreamingResponse(body(), media_type="application/octet-stream", headers={"Content-Length": str(p.stat().st_size)})


gifts.routes(net_router, get_friend)


# ---------------------------------------------------------------- taking (this device asks)

@dataclass
class _Link:
    http: httpx.Client
    url: str  # as paired; http.base_url may point to the address found in this network
    secret: str
    name: str


class FriendService:
    def __init__(self, app: App, publish: Callable[[dict], None] = lambda e: None):
        self.app, self.publish = app, publish
        self.online: dict[str, bool] = {}
        self.denied: set[str] = set()  # it does not know us any more: removed there
        self.paused: str | None = None  # battery | cpu
        self._links: dict[str, _Link] = {}
        self._cpu, self._busy = load.Cpu(), load.Sustained()
        self._wake = threading.Event()
        app.friends = self

    def start(self) -> None:
        gifts.recover(self.app)
        threading.Thread(target=self._loop, name="friends", daemon=True).start()

    def kick(self) -> None:
        self._wake.set()

    # ------------------------------------------------------------ state
    @property
    def active(self) -> bool:
        return self.app.cfg.friends_enabled and not self.paused

    def _loop(self) -> None:
        last = 0.0
        while True:
            woken = self._wake.wait(5 if self.app.cfg.friends_enabled else None)
            self._wake.clear()
            try:
                self.check_load()
                if self.active and (woken or time.monotonic() - last >= PING_S):
                    last = time.monotonic()
                    self.ping()
            except Exception:
                log.exception("friends")

    def check_load(self, now: float | None = None) -> None:
        cfg, old = self.app.cfg, self.paused
        busy = self._busy.step(self._cpu.pct(), cfg.friends_cpu_pct, time.monotonic() if now is None else now)
        self.paused = ("battery" if cfg.friends_battery_pause and load.on_battery()
                       else "cpu" if cfg.friends_cpu_pause and busy else None)
        if self.paused != old:
            self.publish({"type": "friends"})
            if not self.paused:
                self._wake.set()

    def _link(self, f: Friend) -> _Link:
        ln = self._links.get(f.device_id)
        if ln is None:
            ln = self._links[f.device_id] = _Link(net.pinned_client(f.url, f.cert, f.token, httpx.Timeout(10, connect=4)),
                                                  f.url, net.token_hash(f.token), f.name)
        return ln

    def links(self) -> dict[str, _Link]:
        with self.app.db.session() as s:
            return {f.device_id: self._link(f) for f in s.scalars(select(Friend))}

    def forget(self, device_id: str) -> None:
        self._links.pop(device_id, None)
        self.online.pop(device_id, None)
        self.denied.discard(device_id)

    def ping(self) -> None:
        links = self.links()
        if not links:
            return
        old = (dict(self.online), set(self.denied))
        with ThreadPoolExecutor(min(8, len(links))) as pool:
            for did, ok in zip(links, pool.map(lambda kv: self._reach(*kv), links.items()), strict=True):
                self.online[did] = ok
        if (self.online, self.denied) != old:
            self.publish({"type": "friends"})

    def _reach(self, did: str, ln: _Link) -> bool:
        def hello() -> bool:
            r = ln.http.get("/friends/hello")
            (self.denied.add if r.status_code == 401 else self.denied.discard)(did)
            return r.status_code == 200
        try:
            return hello()
        except httpx.HTTPError:
            pass
        found = net.discover(ln.secret, self.app.cfg.sync_port)
        for u in dict.fromkeys(x for x in (found, ln.url) if x):
            ln.http.base_url = u
            try:
                return hello()
            except httpx.HTTPError:
                continue
        return False

    # ------------------------------------------------------------ asking
    def search(self, title: str, artists: list[str], duration_ms: int) -> list[tuple[str, str, dict]]:
        """[(friend id, friend name, file)] from the friends who are online now."""
        if not self.active:
            return []
        up = {d: ln for d, ln in self.links().items() if self.online.get(d)}
        if not up:
            return []
        body = {"title": title[:300], "artists": artists[:30], "duration_ms": duration_ms}

        def ask(kv: tuple[str, _Link]) -> list[tuple[str, str, dict]]:
            did, ln = kv
            try:
                r = ln.http.post("/friends/search", json=body, timeout=SEARCH_S)
                r.raise_for_status()
                return [(did, ln.name, x) for x in r.json()[:3]]
            except httpx.TransportError:
                self.online[did] = False  # until the next ping
            except (httpx.HTTPError, ValueError, TypeError, KeyError):
                pass
            return []
        with ThreadPoolExecutor(min(8, len(up))) as pool:
            return [x for xs in pool.map(ask, up.items()) for x in xs]

    def download(self, did: str, sha: str, ext: str, dest: Path, max_s: float) -> Path:
        """The file, proved to be the audio that was offered. Gives up early when it would take over `max_s`."""
        from .library.probe import AUDIO_EXTS, audio_hash

        if not self.active:
            raise RuntimeError("обмен выключен")
        if not re.fullmatch(r"[0-9a-f]{64}", sha) or f".{ext}" not in AUDIO_EXTS:
            raise RuntimeError("неверный ответ друга")  # both go into a path here
        ln = self.links().get(did)
        if ln is None:
            raise RuntimeError("друг удалён")
        dest.mkdir(parents=True, exist_ok=True)
        out = dest / f"{sha}.{ext}"
        t0, have = time.monotonic(), 0
        with ln.http.stream("GET", f"/friends/file/{sha}") as r:
            r.raise_for_status()
            size = int(r.headers.get("content-length") or 0)
            if not 0 < size <= MAX_FILE:
                raise RuntimeError("неверный размер файла")
            with out.open("wb") as fh:
                for data in r.iter_bytes(CHUNK):
                    have += len(data)
                    if have > size:
                        raise RuntimeError("неверный размер файла")
                    fh.write(data)
                    dt = time.monotonic() - t0
                    if dt > max_s or (dt > 3 and dt * size / have > max_s):
                        raise RuntimeError("у друга медленная отдача")
                    if not self.app.cfg.friends_enabled:
                        raise RuntimeError("обмен выключен")
        if audio_hash(out) != sha:
            out.unlink()
            raise RuntimeError("файл не совпал с обещанным")
        return out

    def count_got(self, did: str) -> None:
        with self.app.db.session() as s:
            if (f := s.get(Friend, did)) is not None:
                f.got += 1

    # ------------------------------------------------------------ connecting
    def pair(self, url: str, code: str, http: httpx.Client | None = None, cert: str | None = None) -> str:
        """Type the code a friend's Hearth shows. Unlike sync's pair() nothing of the library changes hands."""
        from .sync.client import PairError, join

        mine = secrets.token_urlsafe(32)  # what they will show to us
        d, cert = join(self.app, url, code, "friend", http, cert,
                       friend={"cert": net.own_cert_pem(self.app), "token": mine, "port": self.app.cfg.sync_port})
        did = d["hub_device_id"]
        if did == self.app.identity.device_id:
            raise PairError("это этот же компьютер")
        with self.app.db.session() as s:
            remember(s, did, str(d["hub_name"])[:80], url, cert, token=d["token"], in_hash=net.token_hash(mine))
        self.forget(did)
        self.kick()
        return did

    def status(self) -> dict:
        cfg = self.app.cfg
        with self.app.db.session() as s:
            rows = [{"device_id": f.device_id, "name": f.name, "online": self.online.get(f.device_id, False),
                     "denied": f.device_id in self.denied, "last_seen_at": f.last_seen_at, "got": f.got, "given": f.given}
                    for f in s.scalars(select(Friend).order_by(Friend.created_at))]
        return {"enabled": cfg.friends_enabled, "paused": self.paused, "limit_kb": cfg.friends_limit_kb,
                "battery_pause": cfg.friends_battery_pause, "cpu_pause": cfg.friends_cpu_pause,
                "cpu_pct": cfg.friends_cpu_pct, "friends": rows}
