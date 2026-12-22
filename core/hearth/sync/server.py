"""Hub-side sync API (SPEC §4). Mounted on a separate TLS listener (LAN / Tailscale); every call except
pairing needs a device token. The local UI API never exposes these routes to the network."""

from __future__ import annotations

import hashlib
import secrets
import shutil
import threading
import time
from dataclasses import dataclass
from typing import Literal

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..api.deps import get_app, get_session
from ..context import App
from ..db.models import File, PeerToken, Track
from ..db.ops import now_ms
from ..library.probe import audio_hash
from . import net, store

PAIR_TTL_S = 600
MAX_TRIES = 5  # wrong codes before the shown one is thrown away
ASK_TTL_S = 180  # how long «Подключить?» waits for an answer


@dataclass
class _Code:
    code: str
    kind: str  # device | friend
    user_id: str
    expires: float
    tries: int = 0


@dataclass
class PairRequest:
    """A device that proved it knows the code: the person at this computer still has to say yes."""

    id: str
    kind: str
    user_id: str
    device_id: str
    name: str
    platform: str
    address: str
    expires: float
    ok: bool | None = None
    done: dict | None = None  # the answer already given: a repeated poll (lost response) gets the same


class Pairing:
    """One code at a time, shown in this device's UI; it is never sent over the network (net.py)."""

    def __init__(self):
        self._code: _Code | None = None
        self._asks: dict[str, PairRequest] = {}
        self._lock = threading.Lock()
        self.on_request = lambda r: None

    def new(self, user_id: str, kind: str = "device") -> tuple[str, int]:
        with self._lock:
            self._code = _Code(net.new_code(), kind, user_id, time.time() + PAIR_TTL_S)
            return self._code.code, PAIR_TTL_S

    def check(self, kind: str, fp: str, proof: str, *parts: str) -> tuple[_Code, bytes] | None:
        """Right proof → the code is spent; a wrong one costs a try."""
        with self._lock:
            c = self._code
            if c is None or c.expires < time.time():
                return None
            key = net.code_key(c.code, fp)
            if c.kind == kind and net.same(net.mac(key, "join", kind, *parts, fp), proof):
                self._code = None
                return c, key
            c.tries += 1
            if c.tries >= MAX_TRIES:
                self._code = None
            return None

    def ask(self, **kw) -> PairRequest:
        r = PairRequest(id=secrets.token_urlsafe(24), expires=time.time() + ASK_TTL_S, **kw)
        with self._lock:
            self._asks[r.id] = r
        self.on_request(r)
        return r

    def waiting(self) -> list[PairRequest]:
        now = time.time()
        with self._lock:
            self._asks = {k: r for k, r in self._asks.items() if r.expires > now}
            return [r for r in self._asks.values() if r.ok is None]

    def get(self, rid: str) -> PairRequest | None:
        with self._lock:
            r = self._asks.get(rid)
        return r if r and r.expires > time.time() else None

    def answer(self, rid: str, ok: bool) -> bool:
        r = self.get(rid)
        if r is None or r.ok is not None:
            return False
        r.ok = ok
        return True


@dataclass
class Peer:
    row: PeerToken


def get_peer(authorization: str = Header(""), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")) -> Peer:
    tok = authorization.removeprefix("Bearer ").strip()
    row = s.get(PeerToken, net.token_hash(tok)) if tok else None
    if row is None or row.revoked:
        raise HTTPException(401, "unknown device")
    if app.cfg.role != "hub":  # the listener may run for friends only
        raise HTTPException(403, "этот компьютер больше не главный")
    if row.last_seen_at is None:  # a new token in use: the device's older ones are over (rekey, paired again)
        for old in s.scalars(select(PeerToken).where(PeerToken.device_id == row.device_id,
                                                     PeerToken.token_hash != row.token_hash)):
            s.delete(old)
    row.last_seen_at = now_ms()
    s.commit()  # a file may stream for minutes: no write lock meanwhile
    return Peer(row)


router = APIRouter(prefix="/sync")


class Claim(BaseModel):
    kind: Literal["device", "friend"] = "device"
    device_id: str = Field(max_length=64)
    name: str = Field("", max_length=80)
    platform: str = Field("", max_length=20)
    nonce: str = Field(max_length=100)
    proof: str = Field(max_length=100)


@router.post("/pair/claim")
def claim(body: Claim, request: Request, app: App = Depends(get_app)):
    pairing: Pairing = request.app.state.pairing
    fp = net.cert_fp(net.own_cert_pem(app))
    hit = pairing.check(body.kind, fp, body.proof, body.device_id, body.nonce)
    if hit is None:
        raise HTTPException(403, "код неверный или истёк (после 5 ошибок нужен новый)")
    c, key = hit
    r = pairing.ask(kind=c.kind, user_id=c.user_id, device_id=body.device_id, name=body.name, platform=body.platform,
                    address=request.client.host if request.client else "")
    # our half of the proof: the other side joins only whoever showed the code
    return {"request": r.id, "proof": net.mac(key, "hub", body.kind, body.nonce, fp)}


class FriendSide(BaseModel):
    cert: str = Field(max_length=8000)
    token: str = Field(min_length=32, max_length=200)
    port: int = Field(ge=1, le=65535)


class Finish(BaseModel):
    request: str
    friend: FriendSide | None = None


@router.post("/pair/finish")
def finish(body: Finish, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Polled by the joining device until the person here answered."""
    r = request.app.state.pairing.get(body.request)
    if r is None:
        raise HTTPException(410, "на том компьютере не ответили вовремя")
    if r.ok is None:
        return {"status": "waiting"}
    if not r.ok:
        raise HTTPException(403, "на том компьютере отказали в подключении")
    if r.done:
        return r.done
    token = secrets.token_urlsafe(32)
    out = {"status": "ok", "token": token, "hub_device_id": app.identity.device_id, "hub_name": app.cfg.device_name}
    if r.kind == "friend":
        if body.friend is None:
            raise HTTPException(422, "friend side missing")
        from ..friends import remember

        host = f"[{r.address}]" if ":" in r.address else r.address
        remember(s, r.device_id, r.name, f"https://{host}:{body.friend.port}", body.friend.cert,
                 token=body.friend.token, in_hash=net.token_hash(token))
        s.commit()
        if app.friends is not None:
            app.friends.forget(r.device_id)  # added again: the old connection is over
            app.friends.kick()
    else:
        s.add(PeerToken(token_hash=net.token_hash(token), device_id=r.device_id, user_id=r.user_id, name=r.name,
                        created_at=now_ms(), acked_seq=0, revoked=False))
        out["user_id"] = r.user_id
    r.done = out
    return out


class Rekey(BaseModel):
    device_id: str
    nonce: str = Field(max_length=100)
    proof: str = Field(max_length=100)


@router.post("/rekey")
def rekey(body: Rekey, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """A device paired before TLS (2026-12-06): both sides prove the old token without sending it, bound to this
    certificate; the device gets a new token (the old one travelled unencrypted) and no new code is needed."""
    fp = net.cert_fp(net.own_cert_pem(app))
    for row in s.scalars(select(PeerToken).where(PeerToken.device_id == body.device_id, PeerToken.revoked.is_(False))):
        key = row.token_hash.encode()
        if net.same(net.mac(key, "rekey", body.nonce, fp), body.proof):
            token = secrets.token_urlsafe(32)
            s.add(PeerToken(token_hash=net.token_hash(token), device_id=row.device_id, user_id=row.user_id,
                            name=row.name, created_at=now_ms(), acked_seq=row.acked_seq, revoked=False))
            return {"proof": net.mac(key, "rekey-ok", body.nonce, fp), "token": token}
    raise HTTPException(401, "unknown device")


@router.get("/hello")
def hello(peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    return {"device_id": app.identity.device_id, "name": app.cfg.device_name, "seq": store.max_seq(s),
            "user_id": peer.row.user_id}


class Pull(BaseModel):
    since: int = 0
    limit: int = store.PAGE


@router.post("/pull")
def pull(body: Pull, peer: Peer = Depends(get_peer), s: Session = Depends(get_session, scope="function")):
    # asking for "after N" confirms the device has everything up to N: tombstoned files may go (GC)
    peer.row.acked_seq = max(peer.row.acked_seq, body.since)
    ops, last = store.ops_after(s, body.since, user_id=peer.row.user_id, exclude_device=peer.row.device_id,
                                limit=min(body.limit, store.PAGE))
    return {"ops": ops, "next": last, "done": last >= store.max_seq(s)}


class Push(BaseModel):
    ops: list[dict]


@router.post("/push")
def push(body: Push, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    for op in body.ops:
        if not store.visible_to(op, peer.row.user_id):
            raise HTTPException(403, f"op {op.get('op_id')} belongs to another user")
    store.apply_ops(s, body.ops, app.hlc, app.cfg.lib_root)
    return {"ok": True, "applied": len(body.ops)}


@router.post("/reconcile")
def reconcile(peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Called by a node after it pushed everything: the hub alone folds same-file duplicates."""
    from ..db.ops import Ctx, Writer

    w = Writer(s, Ctx(app.identity.device_id, peer.row.user_id, app.hlc))
    return {"merged": store.reconcile_same_file(s, w, peer.row.user_id)}


@router.get("/cover/{h}")
def cover_get(h: str, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    from ..db.models import Cover

    c = s.get(Cover, h)
    p = app.cfg.covers_dir / c.path_rel if c else None
    if p is None or not p.exists():
        raise HTTPException(404)
    return FileResponse(p, media_type="application/octet-stream")


@router.post("/covers/wanted")
def covers_wanted(body: Have, peer: Peer = Depends(get_peer), app: App = Depends(get_app),
                  s: Session = Depends(get_session, scope="function")):
    from ..db.models import Cover

    out = []
    for h in body.hashes:
        c = s.get(Cover, h)
        if c is not None and c.path_rel and not (app.cfg.covers_dir / c.path_rel).exists():
            out.append(h)
    return {"wanted": out}


@router.put("/cover/{h}")
async def cover_put(h: str, request: Request, peer: Peer = Depends(get_peer), app: App = Depends(get_app)):
    from ..db.models import Cover

    data = await request.body()
    if hashlib.sha256(data).hexdigest() != h:
        raise HTTPException(422, "hash mismatch")
    with app.db.session() as s:
        c = s.get(Cover, h)
        if c is None:
            raise HTTPException(404, "unknown cover")
        dst = app.cfg.covers_dir / c.path_rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".part")
    tmp.write_bytes(data)
    tmp.replace(dst)
    return {"ok": True}


def _own_file(s: Session, peer: Peer, sha: str) -> File:
    f = s.get(File, sha)
    owned = s.scalar(select(Track.id).where(Track.file_hash == sha, Track.user_id == peer.row.user_id).limit(1))
    if f is None or owned is None:
        raise HTTPException(404, "no such file for this user")
    return f


@router.get("/file/{sha}")
def download(sha: str, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    f = _own_file(s, peer, sha)
    p = app.cfg.lib_root / f.path_rel
    if not p.exists():
        raise HTTPException(404, "file is not on this device")
    return FileResponse(p, media_type="application/octet-stream")  # Range requests → 206 (resume)


class Have(BaseModel):
    hashes: list[str]


@router.post("/files/wanted")
def wanted(body: Have, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    """Which of these files the hub lacks on disk (the node uploads them)."""
    out = []
    for h in body.hashes:
        f = s.get(File, h)
        live = s.scalar(select(Track.id).where(Track.file_hash == h, Track.user_id == peer.row.user_id,
                                               Track.deleted.is_(False)).limit(1))
        if f is not None and live and not (app.cfg.lib_root / f.path_rel).exists():
            out.append(h)
    return {"wanted": out}


def _part(app: App, sha: str):
    d = app.cfg.staging_dir / "sync"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{sha}.part"


@router.get("/upload/{sha}")
def upload_offset(sha: str, peer: Peer = Depends(get_peer), app: App = Depends(get_app)):
    p = _part(app, sha)
    return {"offset": p.stat().st_size if p.exists() else 0}


@router.put("/upload/{sha}")
async def upload_chunk(sha: str, offset: int, request: Request, peer: Peer = Depends(get_peer),
                       app: App = Depends(get_app)):
    p = _part(app, sha)
    have = p.stat().st_size if p.exists() else 0
    if offset != have:
        raise HTTPException(409, f"offset mismatch: have {have}")
    with p.open("ab") as fh:
        async for chunk in request.stream():
            fh.write(chunk)
    return {"offset": p.stat().st_size}


@router.post("/upload/{sha}/done")
def upload_done(sha: str, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
    f = _own_file(s, peer, sha)
    p = _part(app, sha)
    if not p.exists():
        raise HTTPException(404, "nothing uploaded")
    if audio_hash(p) != sha:
        p.unlink()
        raise HTTPException(422, "hash mismatch, upload discarded")
    dst = app.cfg.lib_root / f.path_rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(p, dst)
    return {"ok": True}


def create_sync_app(hearth: App) -> FastAPI:
    """The network-facing listener: /sync (own devices) and /friends (friends.py)."""
    from ..friends import net_router

    api = FastAPI(title="Hearth Sync", docs_url=None, redoc_url=None, openapi_url=None)
    api.state.hearth = hearth
    api.state.pairing = getattr(hearth, "pairing", None) or Pairing()
    hearth.pairing = api.state.pairing
    api.include_router(router)
    api.include_router(net_router)
    return api


def gc_hub_files(app: App) -> int:
    """Hub: delete files of tombstoned tracks once every paired device has pulled past the tombstone."""
    n = 0
    with app.db.session() as s:
        peers = list(s.scalars(select(PeerToken).where(PeerToken.revoked.is_(False))))
        floor = min((p.acked_seq for p in peers), default=None)
        for f in store.orphan_files(s):
            ts = store.tombstone_seq(s, f.sha256_audio)
            if ts and (floor is None or ts <= floor):
                store.remove_file(app.cfg.lib_root, f)
                n += 1
    return n


# --- artist photos and Genius answers between the owner's devices (owner 2026-12-21): not library data, a shared
# cache — Genius may refuse one device («not a robot») and answer another. Devices only (friends never get here).
class GeniusRows(BaseModel):
    keys: list[str] = Field(default_factory=list, max_length=200)
    rows: list[dict] = Field(default_factory=list, max_length=200)


def genius_index(app: App) -> dict[str, int]:
    import json

    from ..db.models import HttpCache
    from ..metadata.genius import CACHE_PREFIXES, useful

    out = {}
    with app.db.session() as s:
        for k, t, body in s.execute(select(HttpCache.key, HttpCache.fetched_at, HttpCache.body).where(
                HttpCache.status == 200, or_(*[HttpCache.key.startswith(p) for p in CACHE_PREFIXES]))):
            try:  # only answers worth having: an empty newer one must not hide the other device's good one
                if useful(json.loads(body)):
                    out[k] = t
            except ValueError:
                pass
    return out


def genius_rows(app: App, keys: list[str]) -> list[dict]:
    from ..db.models import HttpCache
    from ..metadata.genius import CACHE_PREFIXES

    with app.db.session() as s:
        return [{"key": r.key, "body": r.body, "fetched_at": r.fetched_at} for k in keys
                if k.startswith(CACHE_PREFIXES) and (r := s.get(HttpCache, k)) is not None and r.status == 200]


def genius_put(app: App, rows: list[dict]) -> int:
    """Newer answers only, and only Genius JSON that parses. Better old than broken (owner 2026-12-22: after the
    devices met, some descriptions on the PC broke): an answer that is not worth having never replaces one that
    is, and one that is replaces a 404 or an empty one whatever their age."""
    import json

    from ..db.models import HttpCache
    from ..metadata.genius import CACHE_PREFIXES, useful

    n = 0
    with app.db.session() as s:
        for r in rows:
            key, body, at = r.get("key"), r.get("body"), r.get("fetched_at")
            if not (isinstance(key, str) and key.startswith(CACHE_PREFIXES) and isinstance(body, str)
                    and isinstance(at, int) and len(body) < 4_000_000):
                continue
            try:
                good = useful(json.loads(body))
            except ValueError:
                continue
            old = s.get(HttpCache, key)
            if old is not None:
                try:
                    old_good = old.status == 200 and useful(json.loads(old.body))
                except ValueError:
                    old_good = False
                if old_good and (not good or old.fetched_at >= at):
                    continue
                if not good and old.status == 200 and old.fetched_at >= at:
                    continue
            s.merge(HttpCache(key=key, status=200, body=body, fetched_at=min(at, now_ms())))
            n += 1
        s.commit()
    return n


def own_device(peer: Peer = Depends(get_peer), app: App = Depends(get_app)) -> Peer:
    """Extras go to the hub owner's devices only: the list of photos would tell another user whom one listens to."""
    if peer.row.user_id != app.user_id:
        raise HTTPException(403, "only the owner's devices")
    return peer


@router.get("/extras/index")
def extras_index(peer: Peer = Depends(own_device), app: App = Depends(get_app)):
    from ..library import artist_photos as ap

    return {"photos": ap.sync_index(app), "genius": genius_index(app)}


@router.get("/extras/photo/{fname}")
def extras_photo(fname: str, peer: Peer = Depends(own_device), app: App = Depends(get_app)):
    from ..library import artist_photos as ap

    data = ap.sync_read(app, fname)
    if data is None:
        raise HTTPException(404)
    return Response(data, media_type="image/webp")


@router.put("/extras/photo/{fname}")
async def extras_photo_put(fname: str, request: Request, mtime: int, peer: Peer = Depends(own_device), app: App = Depends(get_app)):
    from ..library import artist_photos as ap

    if not ap.sync_write(app, fname, await request.body(), mtime):
        raise HTTPException(422, "not a photo")
    return {"ok": True}


@router.post("/extras/genius/get")
def extras_genius_get(body: GeniusRows, peer: Peer = Depends(own_device), app: App = Depends(get_app)):
    return {"rows": genius_rows(app, body.keys)}


@router.post("/extras/genius/put")
def extras_genius_put(body: GeniusRows, peer: Peer = Depends(own_device), app: App = Depends(get_app)):
    return {"stored": genius_put(app, body.rows)}
