"""Runs inside Core: the hub's network listener and the node's "ping the hub every 45 s, sync when it
appears" loop (SPEC §4.3). Status is kept in memory for the UI indicator."""

from __future__ import annotations

import logging
import os
import shutil
import socket
import subprocess
import threading
import time
from collections.abc import Callable

from sqlalchemy import select

from ..context import App
from ..db.models import PeerToken, SyncPeer
from .client import SyncClient
from .server import create_sync_app, gc_hub_files

log = logging.getLogger("hearth.sync")
PING_S = 45


class SyncService:
    def __init__(self, app: App, publish: Callable[[dict], None] = lambda e: None):
        self.app = app
        self.publish = publish
        self.online: dict[str, bool] = {}
        self.running = False
        self.last_report: dict | None = None
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._server = None
        self._clients: dict[str, SyncClient] = {}
        self.listen_error: str | None = None

    # ---------------------------------------------------------------- lifecycle
    def start(self) -> None:
        if self.app.cfg.role == "hub":
            self.start_listener()
        threading.Thread(target=self._loop, name="sync", daemon=True).start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._server is not None:
            self._server.should_exit = True

    def start_listener(self) -> None:
        if self._server is not None:
            return
        import uvicorn

        cfg = uvicorn.Config(create_sync_app(self.app), host=self.app.cfg.sync_host, port=self.app.cfg.sync_port,
                             log_level="warning", timeout_graceful_shutdown=2)
        self._server = uvicorn.Server(cfg)

        def run():
            try:
                self._server.run()
            except (OSError, SystemExit) as e:
                self.listen_error = str(e)
            if not self._server.started:
                self.listen_error = self.listen_error or f"порт {self.app.cfg.sync_port} занят"
                self._server = None

        threading.Thread(target=run, name="sync-listener", daemon=True).start()

    @property
    def listening(self) -> bool:
        return bool(self._server and self._server.started)

    def kick(self) -> None:
        self._wake.set()

    # ---------------------------------------------------------------- loop
    def _loop(self) -> None:
        time.sleep(2)
        while not self._stop.is_set():
            try:
                self.tick()
            except Exception:
                log.exception("sync tick failed")
            self._wake.wait(PING_S)
            self._wake.clear()

    def tick(self) -> None:
        if self.app.cfg.role == "hub":
            if gc_hub_files(self.app):
                self.publish({"type": "library_changed"})
        with self.app.db.session() as s:
            peers = [p.device_id for p in s.scalars(select(SyncPeer))]
        for pid in peers:
            c = self._clients.get(pid) or self._clients.setdefault(pid, SyncClient(self.app, pid))
            try:
                c.hello()
                self.online[pid] = True
            except Exception:
                self.online[pid] = False
                self.publish({"type": "sync"})
                continue
            self.running = True
            self.publish({"type": "sync"})
            try:
                rep = c.run_once()
            finally:
                self.running = False
            self.last_report = rep.__dict__
            if rep.pulled or rep.downloaded or rep.removed:
                self.publish({"type": "library_changed"})
            self.publish({"type": "sync"})

    def forget_client(self, pid: str) -> None:
        self._clients.pop(pid, None)

    # ---------------------------------------------------------------- status for the UI
    def status(self) -> dict:
        with self.app.db.session() as s:
            hubs = [{"device_id": p.device_id, "name": p.name, "url": p.url, "online": self.online.get(p.device_id),
                     "last_sync_at": p.last_sync_at, "last_error": p.last_error}
                    for p in s.scalars(select(SyncPeer))]
            devices = [{"device_id": t.device_id, "name": t.name, "last_seen_at": t.last_seen_at}
                       for t in s.scalars(select(PeerToken).where(PeerToken.revoked.is_(False)))]
        return {"role": self.app.cfg.role, "device_name": self.app.cfg.device_name, "running": self.running,
                "listening": self.listening, "listen_error": self.listen_error, "sync_port": self.app.cfg.sync_port,
                "addresses": addresses(self.app.cfg.sync_port) if self.app.cfg.role == "hub" else [],
                "hubs": hubs, "devices": devices, "last_report": self.last_report}


def addresses(port: int) -> list[str]:
    """Where a node can reach this hub: Tailscale first (works from anywhere), then the LAN address."""
    out = []
    exe = shutil.which("tailscale") or (r"C:\Program Files\Tailscale\tailscale.exe" if os.name == "nt" else "tailscale")
    try:
        ts = subprocess.run([exe, "ip", "-4"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3)
        out += [f"http://{ip.strip()}:{port}" for ip in ts.stdout.split() if ip.strip()]
        st = subprocess.run([exe, "status", "--self", "--json"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3)
        import json

        dns = (json.loads(st.stdout).get("Self") or {}).get("DNSName", "").rstrip(".")
        if dns:
            out.insert(0, f"http://{dns}:{port}")
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sk:
            sk.connect(("10.255.255.255", 1))  # no packet is sent; picks the LAN interface
            out.append(f"http://{sk.getsockname()[0]}:{port}")
    except OSError:
        pass
    return list(dict.fromkeys(out))
