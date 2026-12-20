"""Runs inside Core: the hub's network listener and the node's "ping the hub every 45 s, sync when it
appears" loop (SPEC §4.3). Status is kept in memory for the UI indicator."""

from __future__ import annotations

import logging
import os
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
from collections.abc import Callable

import httpx
from sqlalchemy import select

from ..context import App
from ..db.models import Friend, PeerToken, SyncPeer
from . import net, store
from .client import PairError, SyncClient, _NotOnHub, rekey
from .server import Pairing, create_sync_app, gc_hub_files

log = logging.getLogger("hearth.sync")
PING_S = 45


class SyncService:
    def __init__(self, app: App, publish: Callable[[dict], None] = lambda e: None):
        self.app = app
        self.publish = publish
        app.sync = self
        self.online: dict[str, bool] = {}
        self.running = False
        self.last_report: dict | None = None
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._server = None
        self._clients: dict[str, SyncClient] = {}
        self.listen_error: str | None = None
        self._responder: net.Responder | None = None
        self._thread: threading.Thread | None = None
        self._listen_lock = threading.Lock()
        self.pairing = getattr(app, "pairing", None) or Pairing()
        app.pairing = self.pairing
        self.pairing.on_request = lambda r: publish({"type": "pair_request"})

    # ---------------------------------------------------------------- lifecycle
    def start(self) -> None:
        self.refresh_listener()
        threading.Thread(target=self._loop, name="sync", daemon=True).start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        self._stop_listener()

    def refresh_listener(self) -> None:
        """The port is open only while there is a reason: the main computer, or the exchange with friends is on."""
        with self._listen_lock:
            want = self.app.cfg.role == "hub" or self.app.cfg.friends_enabled
            if want and self._server is None:
                self._start_listener()
            elif not want:
                self._stop_listener()

    def _stop_listener(self) -> None:
        if self._responder is not None:
            self._responder.stop()
            self._responder = None
        srv, self._server = self._server, None
        if srv is not None:
            srv.should_exit = True
            if self._thread is not None:
                self._thread.join(4)  # the port is free again before a possible new start

    def _start_listener(self) -> None:
        import uvicorn

        self.listen_error = None
        cert, key = net.own_cert(self.app)
        cfg = uvicorn.Config(create_sync_app(self.app), host=self.app.cfg.sync_host, port=self.app.cfg.sync_port,
                             log_level="warning", timeout_graceful_shutdown=2, ssl_certfile=str(cert), ssl_keyfile=str(key))
        srv = self._server = uvicorn.Server(cfg)

        def run():
            err = None
            try:
                srv.run()
            except (OSError, SystemExit) as e:
                err = str(e)
            if not srv.started and self._server is srv:
                self.listen_error = err or f"порт {self.app.cfg.sync_port} занят"
                self._server = None

        self._thread = threading.Thread(target=run, name="sync-listener", daemon=True)
        self._thread.start()
        try:
            self._responder = net.Responder(self.app.cfg.sync_host, self.app.cfg.sync_port, self._known_secrets)
        except OSError as e:  # only the search by a changed address is lost
            log.warning("discovery: %s", e)

    def _known_secrets(self) -> list[str]:
        with self.app.db.session() as s:
            out = []
            if self.app.cfg.role == "hub":
                out += s.scalars(select(PeerToken.token_hash).where(PeerToken.revoked.is_(False)))
            if self.app.cfg.friends_enabled:
                out += s.scalars(select(Friend.in_hash))
            return out

    @property
    def listening(self) -> bool:
        return bool(self._server and self._server.started)

    def kick(self) -> None:
        self._wake.set()

    # ---------------------------------------------------------------- loop
    def _loop(self) -> None:
        time.sleep(2)
        try:
            from .store import repush_once

            with self.app.db.session() as s:
                if repush_once(s):
                    log.info("sync: the whole log goes to the peers once more (ops a hub failed to keep)")
        except Exception:
            log.exception("repush_once")
        try:  # before the first sync: rows of library tracks that never left this device (recs/cache.py)
            from ..recs.cache import republish_lost

            if (n := republish_lost(self.app)):
                log.info("sync: %d library tracks republished", n)
        except Exception:
            log.exception("republish_lost")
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
            with self.app.db.session() as s:  # a track brought back on a device: its file leaves the hub's trash
                if store.untrash(s, self.app.cfg.lib_root):
                    self.publish({"type": "library_changed"})
        with self.app.db.session() as s:
            peers = [p.device_id for p in s.scalars(select(SyncPeer))]
        for pid in peers:
            try:
                c = self._clients.get(pid)
                if c is None:
                    self._secure(pid)
                    c = self._clients[pid] = SyncClient(self.app, pid)
                c.reach()
                self.online[pid] = True
            except Exception as e:
                self.online[pid] = False
                if isinstance(e, (httpx.HTTPStatusError, ssl.SSLError, PairError)):  # it is there but refuses us
                    log.warning("sync with %s: %s", pid, e)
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

    def fetch_file(self, sha: str, rel: str) -> str:
        """One file now, not at the next round (library/refetch.py): here | absent (no device we can ask has it) |
        later (the main computer is off, or we are the main one and a device may bring it)."""
        with self.app.db.session() as s:
            peers = [p.device_id for p in s.scalars(select(SyncPeer))]
        if not peers:
            return "later"
        out = "absent"
        for pid in peers:
            try:
                c = self._clients.get(pid)
                if c is None:
                    self._secure(pid)
                    c = self._clients[pid] = SyncClient(self.app, pid)
                c.reach()
                if not c.lock.acquire(timeout=15):  # a long sync is running: it brings the file itself
                    return "later"
                try:
                    if not (self.app.cfg.lib_root / rel).exists():
                        c._download(sha, rel)
                finally:
                    c.lock.release()
                return "here"
            except _NotOnHub:
                continue
            except Exception as e:
                log.info("file %s from %s: %r", rel, pid, e)
                out = "later"
        return out

    def _secure(self, pid: str) -> None:
        """A peer from before TLS: move it over (client.rekey), wherever in this network the hub is now."""
        with self.app.db.session() as s:
            p = s.get(SyncPeer, pid)
            if p.cert:
                return
            token = p.token
        try:
            rekey(self.app, pid)
        except OSError:  # not at the old address
            found = net.discover(net.token_hash(token), self.app.cfg.sync_port)
            if not found:
                raise
            rekey(self.app, pid, url=found)
        log.info("sync with %s: encrypted now", pid)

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
                "addresses": addresses(self.app.cfg.sync_port) if self._server is not None else [],
                # what the Windows firewall knows Hearth as: the venv's python.exe only starts this one
                "program": getattr(sys, "_base_executable", None) or sys.executable,
                "hubs": hubs, "devices": devices, "last_report": self.last_report}


def addresses(port: int) -> list[str]:
    """Where a node can reach this hub: Tailscale first (works from anywhere), then the LAN address."""
    out = []
    exe = shutil.which("tailscale") or (r"C:\Program Files\Tailscale\tailscale.exe" if os.name == "nt" else "tailscale")
    try:
        ts = subprocess.run([exe, "ip", "-4"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3)
        out += [f"{ip.strip()}:{port}" for ip in ts.stdout.split() if ip.strip()]
        st = subprocess.run([exe, "status", "--self", "--json"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3)
        import json

        dns = (json.loads(st.stdout).get("Self") or {}).get("DNSName", "").rstrip(".")
        if dns:
            out.insert(0, f"{dns}:{port}")
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sk:
            sk.connect(("10.255.255.255", 1))  # no packet is sent; picks the LAN interface
            out.append(f"{sk.getsockname()[0]}:{port}")
    except OSError:
        pass
    return list(dict.fromkeys(out))
