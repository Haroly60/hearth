"""Local (127.0.0.1) controls for sync: status indicator, pairing code on the hub, pairing on a node."""

from __future__ import annotations

import socket
from typing import Literal
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import gifts
from ..context import App
from ..db.models import Friend, FriendOffer, PeerToken, SyncPeer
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
    svc(request).refresh_listener()
    return svc(request).status()


class CodeBody(BaseModel):
    kind: Literal["device", "friend"] = "device"


@router.post("/code")
def code(request: Request, body: CodeBody | None = None, app: App = Depends(get_app)):
    kind = body.kind if body else "device"
    if kind == "device" and app.cfg.role != "hub":
        raise HTTPException(400, "этот компьютер не главный (hub)")
    if kind == "friend" and not app.cfg.friends_enabled:
        raise HTTPException(400, "обмен с друзьями выключен")
    c, ttl = svc(request).pairing.new(app.user_id, kind)
    return {"code": f"{c[:4]}-{c[4:]}", "ttl_s": ttl, "addresses": svc(request).status()["addresses"]}


@router.get("/requests")
def requests(request: Request):
    """Devices that typed the right code and wait for «Подключить?»."""
    return [{"id": r.id, "kind": r.kind, "name": r.name, "platform": r.platform, "address": r.address}
            for r in svc(request).pairing.waiting()]


class Answer(BaseModel):
    ok: bool


@router.post("/requests/{rid}")
def answer(rid: str, body: Answer, request: Request):
    return {"ok": svc(request).pairing.answer(rid, body.ok)}


class PairBody(BaseModel):
    url: str  # or several, separated by spaces (an invitation carries every address of the computer)
    code: str


def why(e: BaseException, host: str, friend: bool) -> str:
    """What to do about a connection that failed, instead of «[Errno 11001] getaddrinfo failed» (2026-12-06, a
    friend's screenshot). httpx wraps the socket error: look through the causes."""
    chain: list[BaseException] = []
    cur: BaseException | None = e
    while cur is not None and cur not in chain:
        chain.append(cur)
        cur = cur.__cause__ or cur.__context__
    if any(isinstance(x, socket.gaierror) for x in chain):
        if not host.endswith(".ts.net"):
            return f"адрес {host} не найден: проверь, нет ли опечатки"
        name = host.split(".")[0]
        return (f"имя {host} не найдено. Открой Tailscale: если {name} есть в списке, введи его адрес на 100. вместо "
                f"имени (имена может ломать VPN). Если {name} там нет: "
                + ("друг должен поделиться им (Share), а ты — принять приглашение" if friend
                   else "на обоих устройствах нужен вход в один аккаунт"))
    if any(isinstance(x, ConnectionRefusedError) for x in chain):
        return (f"{host} в сети, но Hearth там не принимает подключения: он запущен и "
                + ("обмен с друзьями включён?" if friend else "включено «Этот компьютер — главный»?"))
    if any(isinstance(x, (TimeoutError, httpx.TimeoutException)) for x in chain):
        return (f"{host} не отвечает. Он включён и Hearth там запущен? Если да, подключение мог закрыть "
                "брандмауэр Windows (что сделать на том компьютере, написано в инструкции) или мешает VPN: "
                "выключи его на обоих и попробуй ещё раз")
    return f"не удалось связаться с {host}: {e}"


def _connect(app: App, body: PairBody, fn, friend: bool = False):
    from ..sync import net
    from ..sync.client import PairError

    try:
        urls = list(dict.fromkeys(net.norm_url(u, app.cfg.sync_port) for u in body.url.split()))[:6]
        if not urls:
            raise ValueError
    except ValueError as e:
        raise HTTPException(422, "неверный адрес") from e
    if len(urls) > 1:
        urls = _answering(app, urls, friend)
    refused: PairError | None = None
    for url in urls:
        try:
            return fn(url, body.code)
        except PairError as e:
            refused = refused or e
        except Exception as e:
            if url == urls[-1] and refused is None:
                raise HTTPException(502, why(e, urlsplit(url).hostname or url, friend)) from e
    raise HTTPException(403, str(refused)) from refused


def _answering(app: App, urls: list[str], friend: bool) -> list[str]:
    """The addresses of an invitation that answer, in its order (Tailscale first: it works from anywhere), one per
    computer. 192.168.0.5 of the friend's network may be another computer in ours, so there can be several."""
    import ssl
    from concurrent.futures import ThreadPoolExecutor

    from ..sync import net

    def probe(url: str) -> str | Exception:
        try:
            return net.fetch_cert(url, timeout=6)
        except ssl.SSLError:
            return url  # an older Hearth: pairing says so
        except Exception as e:
            return e

    with ThreadPoolExecutor(len(urls)) as pool:
        got = list(pool.map(probe, urls))
    seen = {net.own_cert_pem(app).strip()}
    out = []
    for url, cert in zip(urls, got, strict=True):
        if isinstance(cert, str) and cert.strip() not in seen:
            seen.add(cert.strip())
            out.append(url)
    if out:
        return out
    if any(isinstance(g, str) for g in got):
        raise HTTPException(403, "это приглашение с этого же компьютера: отправь его другу")
    # a refusal says more than silence, silence more than a name that is not known
    order = (ConnectionRefusedError, TimeoutError)
    url, e = min(zip(urls, got, strict=True), key=lambda x: next((i for i, t in enumerate(order) if isinstance(x[1], t)), 9))
    if friend and not any(h.endswith(".ts.net") or h.startswith("100.") for h in (urlsplit(u).hostname or "" for u in urls)):
        raise HTTPException(502, "компьютер друга не отвечает. В приглашении только адрес домашней сети: если вы в разных "
                                 "сетях, обоим нужен Tailscale (шаги ниже), а потом — новое приглашение")
    raise HTTPException(502, why(e, urlsplit(url).hostname or url, friend))


@router.post("/pair")
def pair_with_hub(body: PairBody, request: Request, app: App = Depends(get_app)):
    """Returns when the person at the main computer answered (≤ 3 minutes)."""
    from ..sync.client import pair

    peer = _connect(app, body, lambda url, code: pair(app, url, code))
    svc(request).forget_client(peer.device_id)
    svc(request).kick()
    return svc(request).status()


# ---------------------------------------------------------------- friends (hearth/friends.py)

@router.get("/friends")
def friends(request: Request):
    return request.app.state.friends.status()


class FriendOptions(BaseModel):
    enabled: bool | None = None
    limit_kb: int | None = Field(None, ge=0, le=1_000_000)
    battery_pause: bool | None = None
    cpu_pause: bool | None = None
    cpu_pct: int | None = Field(None, ge=20, le=100)


@router.patch("/friends")
def friend_options(body: FriendOptions, request: Request, app: App = Depends(get_app)):
    for k, v in body.model_dump(exclude_none=True).items():
        setattr(app.cfg, f"friends_{k}", v)
    app.cfg.save()
    if body.enabled is not None:
        svc(request).refresh_listener()
    fr = request.app.state.friends
    fr.check_load()
    fr.kick()
    return fr.status()


@router.post("/friends/pair")
def pair_friend(body: PairBody, request: Request, app: App = Depends(get_app)):
    if not app.cfg.friends_enabled:
        raise HTTPException(400, "обмен с друзьями выключен")
    _connect(app, body, request.app.state.friends.pair, friend=True)
    return request.app.state.friends.status()


@router.delete("/friends/{device_id}")
def drop_friend(device_id: str, request: Request, s: Session = Depends(get_session, scope="function")):
    f = s.get(Friend, device_id)
    if f is None:
        raise HTTPException(404)
    s.delete(f)
    s.query(FriendOffer).filter(FriendOffer.device_id == device_id).delete()
    request.app.state.friends.forget(device_id)
    return {"ok": True}


class SendBody(BaseModel):
    track_ids: list[str] = Field(min_length=1)


@router.post("/friends/{device_id}/send")
def send_tracks(device_id: str, body: SendBody, request: Request):
    """«Отправить другу»: the friend decides whether to take them (hearth/gifts.py)."""
    try:
        return {"sent": gifts.send(request.app.state.friends, device_id, body.track_ids)}
    except gifts.SendError as e:
        raise HTTPException(409, str(e)) from e


@router.get("/offers")
def offers(app: App = Depends(get_app)):
    return gifts.offers(app)


@router.post("/offers/{oid}")
def answer_offer(oid: str, body: Answer, request: Request):
    return {"ok": gifts.answer(request.app.state.friends, oid, body.ok)}


@router.get("/pending-deletes")
def pending_deletes(app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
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
def resolve_pending(body: PendingBody, app: App = Depends(get_app), s: Session = Depends(get_session, scope="function")):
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
def unpair_hub(device_id: str, request: Request, s: Session = Depends(get_session, scope="function")):
    p = s.get(SyncPeer, device_id)
    if p is None:
        raise HTTPException(404)
    s.delete(p)
    svc(request).forget_client(device_id)
    return {"ok": True}


@router.delete("/device/{device_id}")
def revoke_device(device_id: str, s: Session = Depends(get_session, scope="function")):
    for t in s.query(PeerToken).filter(PeerToken.device_id == device_id):
        t.revoked = True
    return {"ok": True}
