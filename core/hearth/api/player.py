"""The line between the window and the queue in Core (player/host.py)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
from pathlib import Path

import httpx
from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect

from ..player.host import PlayerHost
from ..player.sound import Sound, program
from .guard import HEADER

log = logging.getLogger("hearth.player")
router = APIRouter()
TAKEN = 4001  # another window has the line now


def host_of(app) -> PlayerHost | None:
    """Made by the first window. None: this Core was started without the script (the queue lives in the window)."""
    st = app.state
    if getattr(st, "player", None) is None or st.player.failed:
        script = Path(os.environ.get("HEARTH_PLAYER_JS", ""))
        if not script.is_file():
            return None
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1", timeout=None,
                                   headers={HEADER.decode(): os.environ.get("HEARTH_UI_KEY", "")})

        async def fetch(method: str, path: str, body: str | None) -> tuple[int, str]:
            r = await client.request(method, path, content=body, headers={"content-type": "application/json"} if body is not None else None)
            return r.status_code, r.text

        def find(track_id: str) -> tuple[str, float]:
            from .library import sound_file

            with st.hearth.db.session() as s:
                path, ms = sound_file(st.hearth, s, track_id)
            return str(path), ms / 1000

        exe = program()
        make = (lambda news, picture: Sound(exe, find, news, picture)) if exe else None
        st.player = PlayerHost(script, st.hearth.cfg.data_dir / "player.json", fetch, asyncio.get_running_loop(), make)
    return st.player


@router.post("/player/close")
async def player_close(request: Request):
    """The app quits: what was heard is written down, the queue is saved. On Windows Core is ended right after this, without a signal."""
    p = getattr(request.app.state, "player", None)
    if p:
        await asyncio.to_thread(p.close)
    return {"ok": True}


@router.websocket("/player/ws")
async def player_ws(sock: WebSocket):
    await sock.accept()
    host = host_of(sock.app)
    if host is None:
        return await sock.close(1011)
    loop, q = asyncio.get_running_loop(), asyncio.Queue()

    def out(m: str) -> None:
        loop.call_soon_threadsafe(q.put_nowait, m)

    async def write() -> None:
        while m := await q.get():
            await sock.send_text(m)
        with contextlib.suppress(RuntimeError, WebSocketDisconnect):  # it has gone by itself
            await sock.close(TAKEN if host.out is not out and not host.failed else 1011)

    writer = asyncio.create_task(write())
    try:
        first = await sock.receive_json()
        if first.get("t") != "hello":
            return
        if host.out:
            host.out("")  # one window at a time
        host.hello(str(first.get("core") or ""), first.get("storage") or {}, out)
        while True:
            host.message(await sock.receive_text())
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        host.gone(out)
        writer.cancel()
