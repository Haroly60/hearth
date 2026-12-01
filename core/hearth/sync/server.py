"""Hub-side sync API (SPEC §4). Mounted on a separate listener (LAN / Tailscale); every call except
pairing needs a device token. The local UI API never exposes these routes to the network."""

from __future__ import annotations

import hashlib
import secrets
import shutil
import threading
import time
from dataclasses import dataclass

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..api.deps import get_app, get_session
from ..context import App
from ..db.models import File, PeerToken, Track
from ..db.ops import now_ms
from ..library.probe import audio_hash
from . import store

PAIR_TTL_S = 600


@dataclass
class _Code:
    user_id: str
    expires: float


class Pairing:
    """One-time 6-digit codes shown in the hub's UI."""

    def __init__(self):
        self._codes: dict[str, _Code] = {}
        self._lock = threading.Lock()

    def new(self, user_id: str) -> tuple[str, int]:
        code = f"{secrets.randbelow(10**6):06d}"
        with self._lock:
            now = time.time()
            self._codes = {k: v for k, v in self._codes.items() if v.expires > now}
            self._codes[code] = _Code(user_id, now + PAIR_TTL_S)
        return code, PAIR_TTL_S

    def take(self, code: str) -> str | None:
        with self._lock:
            c = self._codes.pop(code.strip(), None)
        return c.user_id if c and c.expires > time.time() else None


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass
class Peer:
    row: PeerToken


def get_peer(authorization: str = Header(""), s: Session = Depends(get_session)) -> Peer:
    tok = authorization.removeprefix("Bearer ").strip()
    row = s.get(PeerToken, token_hash(tok)) if tok else None
    if row is None or row.revoked:
        raise HTTPException(401, "unknown device")
    row.last_seen_at = now_ms()
    return Peer(row)


router = APIRouter(prefix="/sync")


class Claim(BaseModel):
    code: str
    device_id: str
    name: str = ""
    platform: str = ""


@router.post("/pair/claim")
def claim(body: Claim, request: Request, app: App = Depends(get_app), s: Session = Depends(get_session)):
    user_id = request.app.state.pairing.take(body.code)
    if user_id is None:
        raise HTTPException(403, "код неверный или истёк")
    token = secrets.token_urlsafe(32)
    s.add(PeerToken(token_hash=token_hash(token), device_id=body.device_id, user_id=user_id, name=body.name,
                    created_at=now_ms(), acked_seq=0, revoked=False))
    return {"token": token, "hub_device_id": app.identity.device_id, "hub_name": app.cfg.device_name,
            "user_id": user_id}


@router.get("/hello")
def hello(peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session)):
    return {"device_id": app.identity.device_id, "name": app.cfg.device_name, "seq": store.max_seq(s),
            "user_id": peer.row.user_id}


class Pull(BaseModel):
    since: int = 0
    limit: int = store.PAGE


@router.post("/pull")
def pull(body: Pull, peer: Peer = Depends(get_peer), s: Session = Depends(get_session)):
    # asking for "after N" confirms the device has everything up to N: tombstoned files may go (GC)
    peer.row.acked_seq = max(peer.row.acked_seq, body.since)
    ops, last = store.ops_after(s, body.since, user_id=peer.row.user_id, exclude_device=peer.row.device_id,
                                limit=min(body.limit, store.PAGE))
    return {"ops": ops, "next": last, "done": last >= store.max_seq(s)}


class Push(BaseModel):
    ops: list[dict]


@router.post("/push")
def push(body: Push, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session)):
    for op in body.ops:
        if not store.visible_to(op, peer.row.user_id):
            raise HTTPException(403, f"op {op.get('op_id')} belongs to another user")
    store.apply_ops(s, body.ops, app.hlc, app.cfg.lib_root)
    return {"ok": True, "applied": len(body.ops)}


@router.post("/reconcile")
def reconcile(peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session)):
    """Called by a node after it pushed everything: the hub alone folds same-file duplicates."""
    from ..db.ops import Ctx, Writer

    w = Writer(s, Ctx(app.identity.device_id, peer.row.user_id, app.hlc))
    return {"merged": store.reconcile_same_file(s, w, peer.row.user_id)}


@router.get("/cover/{h}")
def cover_get(h: str, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session)):
    from ..db.models import Cover

    c = s.get(Cover, h)
    p = app.cfg.covers_dir / c.path_rel if c else None
    if p is None or not p.exists():
        raise HTTPException(404)
    return FileResponse(p, media_type="application/octet-stream")


@router.post("/covers/wanted")
def covers_wanted(body: Have, peer: Peer = Depends(get_peer), app: App = Depends(get_app),
                  s: Session = Depends(get_session)):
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
def download(sha: str, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session)):
    f = _own_file(s, peer, sha)
    p = app.cfg.lib_root / f.path_rel
    if not p.exists():
        raise HTTPException(404, "file is not on this device")
    return FileResponse(p, media_type="application/octet-stream")  # Range requests → 206 (resume)


class Have(BaseModel):
    hashes: list[str]


@router.post("/files/wanted")
def wanted(body: Have, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session)):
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
def upload_done(sha: str, peer: Peer = Depends(get_peer), app: App = Depends(get_app), s: Session = Depends(get_session)):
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
    """The network-facing listener: /sync only."""
    api = FastAPI(title="Hearth Sync")
    api.state.hearth = hearth
    api.state.pairing = getattr(hearth, "pairing", None) or Pairing()
    hearth.pairing = api.state.pairing
    api.include_router(router)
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
