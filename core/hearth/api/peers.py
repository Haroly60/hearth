"""Local (127.0.0.1) controls for sync: status indicator, pairing code on the hub, pairing on a node."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..context import App
from ..db.models import PeerToken, SyncPeer
from .deps import get_app, get_session

router = APIRouter(prefix="/peers")


def svc(request: Request):
    return request.app.state.sync


@router.get("/status")
def status(request: Request):
    return svc(request).status()


class Role(BaseModel):
    role: Literal["hub", "node"]


@router.put("/role")
def set_role(body: Role, request: Request, app: App = Depends(get_app)):
    app.cfg.role = body.role
    app.cfg.save()
    if body.role == "hub":
        svc(request).start_listener()
    return svc(request).status()


@router.post("/code")
def code(request: Request, app: App = Depends(get_app)):
    if app.cfg.role != "hub":
        raise HTTPException(400, "этот компьютер не главный (hub)")
    from ..sync.server import Pairing

    pairing = getattr(app, "pairing", None)
    if pairing is None:
        pairing = app.pairing = Pairing()
    c, ttl = pairing.new(app.user_id)
    return {"code": c, "ttl_s": ttl, "addresses": svc(request).status()["addresses"]}


class PairBody(BaseModel):
    url: str
    code: str


@router.post("/pair")
def pair_with_hub(body: PairBody, request: Request, app: App = Depends(get_app)):
    from ..sync.client import PairError, pair

    url = body.url.strip()
    if not url.startswith("http"):
        url = "http://" + url
    if url.count(":") < 2:
        url += f":{app.cfg.sync_port}"
    try:
        pair(app, url, body.code)
    except PairError as e:
        raise HTTPException(403, str(e)) from e
    except Exception as e:
        raise HTTPException(502, f"не удалось связаться с {url}: {e}") from e
    svc(request).kick()
    return svc(request).status()


@router.post("/sync")
def sync_now(request: Request):
    svc(request).kick()
    return {"ok": True}


@router.delete("/hub/{device_id}")
def unpair_hub(device_id: str, request: Request, s: Session = Depends(get_session)):
    p = s.get(SyncPeer, device_id)
    if p is None:
        raise HTTPException(404)
    s.delete(p)
    svc(request).forget_client(device_id)
    return {"ok": True}


@router.delete("/device/{device_id}")
def revoke_device(device_id: str, s: Session = Depends(get_session)):
    for t in s.query(PeerToken).filter(PeerToken.device_id == device_id):
        t.revoked = True
    return {"ok": True}
