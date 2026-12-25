"""The line between the window and the queue in Core (player/host.py)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import signal
import sys
from pathlib import Path

import httpx
from fastapi import APIRouter, Query, Request, WebSocket, WebSocketDisconnect

from ..player import desk
from ..player.host import PlayerHost
from ..player.sound import Sound, aside, program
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
        if exe and sys.platform == "win32" and not os.environ.get("HEARTH_BIN"):  # a git folder: it is updated while this runs
            exe = aside(exe, st.hearth.cfg.data_dir / "bin")
        def sounds(news, picture):
            s = Sound(exe, find, news, picture)
            s.keep(st.hearth.cfg.keep_sound)
            return s
        make = sounds if exe else None
        old = getattr(st, "player", None)
        if old is None:
            _journal(st.hearth.cfg.data_dir / "logs")
            log.info("Hearth %s on %s, the sound: %s", os.environ.get("HEARTH_APP_VERSION", "?"), sys.platform, exe or "the window's")
        st.player = PlayerHost(script, st.hearth.cfg.data_dir / "player.json", fetch, asyncio.get_running_loop(), make)
        _without_window(app, st.player, old)
    return st.player


def _journal(logs: Path) -> None:
    """logs/player.log: what the queue, the sound and the tray went through. The installed app has no other log (2026-12-24: a report
    from Windows with nothing to look at). Track ids only, two files of 200 KB."""
    from logging.handlers import RotatingFileHandler

    logs.mkdir(parents=True, exist_ok=True)
    h = RotatingFileHandler(logs / "player.log", maxBytes=200_000, backupCount=1, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(name)s %(levelname)s %(message)s"))
    for n in ("hearth.player", "hearth.sound", "hearth.desk"):
        g = logging.getLogger(n)
        g.setLevel(logging.INFO)
        if not any(isinstance(x, RotatingFileHandler) for x in g.handlers):
            g.addHandler(h)


def leave() -> None:
    """Core ends by itself: as on a signal, everything is saved (api/app.py, lifespan)."""
    signal.raise_signal(signal.SIGINT)


def _without_window(app, p: PlayerHost, old: PlayerHost | None) -> None:
    """Media keys always; an icon in the tray while no window is there."""
    if not p.make_sound:
        return  # the window makes the sound: without it there is nothing to steer
    loop = asyncio.get_running_loop()

    def quit_all() -> None:
        if p.out:
            p.out('{"t":"quit"}')  # the window closes everything, itself included
        else:
            leave()
    p.desk = old.desk if old and old.desk else desk.make(lambda c: host_now(app).command(c), quit_all, loop)
    if p.desk and not (old and old.desk):
        p.desk.keys(app.state.hearth.cfg.global_keys)

    def window(there: bool) -> None:
        async def look() -> None:
            await asyncio.sleep(0 if there else 2)  # a page that is only loaded anew comes back sooner
            if p.desk:
                p.desk.tray(p.out is None)
        asyncio.run_coroutine_threadsafe(look(), loop)
    p.on_window = window


def host_now(app) -> PlayerHost:
    return app.state.player


@router.get("/player/state")
def player_state(request: Request):
    """Electron asks before the window closes: does anything play, may it play on."""
    st = request.app.state
    p = getattr(st, "player", None)
    # the queue says it a quarter of a second later than the sound: ▶ and at once ✕ closed everything
    return {"playing": bool(p and p.sound and (p.playing or p.sound.st["playing"])), "keep": st.hearth.cfg.keep_playing, "told": st.hearth.cfg.keep_told,
            "heard": p.sound.real() if p and p.sound else None,
            "desk": bool(p and p.desk), "taken": p.desk.taken() if p and p.desk else None, "tray": bool(p and p.desk and p.desk.has_tray())}


@router.post("/player/stay")
def player_stay(request: Request):
    """Electron goes, the music plays on: from now on nobody reads what Core prints."""
    log.info("the window goes, the music stays")
    logs = request.app.state.hearth.cfg.data_dir / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    f = os.open(logs / "core.log", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    for n, s in ((1, sys.stdout), (2, sys.stderr)):
        with contextlib.suppress(OSError, ValueError, AttributeError):
            s.flush()
        os.dup2(f, n)
    os.close(f)
    return {"ok": True}


@router.post("/player/close")
async def player_close(request: Request, leave_too: bool = Query(False, alias="leave")):
    """The app quits: what was heard is written down, the queue is saved. On Windows Core is ended right after this, without a signal.
    `leave`: and Core ends by itself, should nobody manage to end it."""
    log.info("the app quits")
    p = getattr(request.app.state, "player", None)
    if p:
        await asyncio.to_thread(p.close)
    if leave_too:
        asyncio.get_running_loop().call_later(0.5, leave)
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
