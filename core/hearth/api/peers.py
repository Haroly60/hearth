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


@router.get("/pending-deletes")
def pending_deletes(app: App = Depends(get_app), s: Session = Depends(get_session)):
    """Tracks deleted on another device, waiting for «удалить и здесь» / «оставить»."""
    from ..db.models import Device, PendingDelete, Track

    out = []
    for p in s.query(PendingDelete).order_by(PendingDelete.at.desc()):
        t = s.get(Track, p.track_id)
        if t is None or t.deleted:
            s.delete(p)
            continue
        dev = s.get(Device, p.device_id)
        out.append({"track_id": t.id, "title": t.title, "artists": t.artists_json,
                    "device": dev.name if dev else "другое устройство", "at": p.at})
    return out


class PendingBody(BaseModel):
    ids: list[str]
    action: Literal["delete", "keep"]


@router.post("/pending-deletes")
def resolve_pending(body: PendingBody, app: App = Depends(get_app), s: Session = Depends(get_session)):
    from ..db.models import PendingDelete, Track
    from ..library.remove import remove_tracks

    if body.action == "delete":
        n = remove_tracks(s, app, body.ids)
    else:  # keep: re-assert "not deleted" with a fresh stamp, so it wins on every device
        w = app.writer(s)
        n = 0
        for tid in body.ids:
            t = s.get(Track, tid)
            if t is not None and not t.deleted:
                w.touch(t, "deleted")
                n += 1
    s.query(PendingDelete).filter(PendingDelete.track_id.in_(body.ids)).delete()
    return {"done": n}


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
