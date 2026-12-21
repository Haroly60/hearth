"""Node-side sync (SPEC §4.2): this device ↔ hub. Push our ops, pull the hub's, then move files both ways.
Every step is resumable: cursors advance only after the other side confirmed, file transfers continue
from the bytes already there and are verified by the audio hash before they count."""

from __future__ import annotations

import logging
import platform as _platform
import secrets
import shutil
import ssl
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import httpx
from sqlalchemy import select

from ..context import App
from ..db.models import File, SyncPeer
from ..db.ops import now_ms
from ..library.probe import audio_hash
from . import net, store

CHUNK = 1 << 20


log = logging.getLogger(__name__)

@dataclass
class SyncReport:
    pushed: int = 0
    pulled: int = 0
    downloaded: int = 0
    uploaded: int = 0
    removed: int = 0
    merged: int = 0
    covers: int = 0
    extras: int = 0  # artist photos and Genius answers brought or given
    unavailable: int = 0  # files no device has given the hub yet (not an error)
    errors: list[str] = field(default_factory=list)


class _NotOnHub(Exception):
    """HTTP 404 for a file: the hub does not have it (yet)."""


def join(app: App, url: str, code: str, kind: str, http: httpx.Client | None = None, cert: str | None = None,
         friend: dict | None = None, poll_s: float = 1.0) -> tuple[dict, str]:
    """Prove the code to the device that shows it, check that it knows the code too, wait for the person there to
    say yes. Returns (its answer, its certificate). `friend`: our side of a friendship, sent only after its proof."""
    if cert is None:
        try:
            cert = net.fetch_cert(url)
        except ssl.SSLError as e:  # an older Hearth speaks plain HTTP on this port
            raise PairError("на том компьютере старая версия Hearth: обнови её и попробуй снова") from e
    c = http or net.pinned_client(url, cert)
    fp, nonce = net.cert_fp(cert), secrets.token_urlsafe(16)
    key = net.code_key(code, fp)

    def call(path: str, body: dict) -> dict:
        r = c.post(path, json=body)
        if r.status_code != 200:
            raise PairError(r.json().get("detail", r.text) if r.headers.get("content-type", "").startswith(
                "application/json") else r.text)
        return r.json()

    d = call("/sync/pair/claim", {"kind": kind, "device_id": app.identity.device_id, "name": app.cfg.device_name[:80],
                                  "platform": _platform.system().lower()[:20], "nonce": nonce,
                                  "proof": net.mac(key, "join", kind, app.identity.device_id, nonce, fp)})
    if not net.same(str(d.get("proof", "")), net.mac(key, "hub", kind, nonce, fp)):
        raise PairError("тот компьютер не подтвердил код: подключение отменено")
    while True:  # the other side ends it: yes, no, or 410 after 3 minutes
        r = call("/sync/pair/finish", {"request": d["request"], "friend": friend})
        if r["status"] == "ok":
            return r, cert
        time.sleep(poll_s)


def pair(app: App, url: str, code: str, http: httpx.Client | None = None, cert: str | None = None) -> SyncPeer:
    """Claim a code shown on the hub; from now on this device's data belongs to the hub's user."""
    url = url.rstrip("/")
    d, cert = join(app, url, code, "device", http, cert)
    backup_db(app, "before-pair")
    with app.db.session() as s:
        store.rehome_user(s, app.user_id, d["user_id"])
        peer = s.get(SyncPeer, d["hub_device_id"]) or SyncPeer(device_id=d["hub_device_id"], pulled_seq=0,
                                                                 pushed_seq=0)
        peer.url, peer.token, peer.name, peer.cert = url, d["token"], d["hub_name"], cert
        s.merge(peer)
    app.set_user(d["user_id"])
    with app.db.session() as s:
        return s.get(SyncPeer, d["hub_device_id"])


def rekey(app: App, peer_id: str, http: httpx.Client | None = None, cert: str | None = None, url: str | None = None) -> None:
    """Paired before TLS: move to it without a new code (server.rekey). The old token is proved, never sent."""
    with app.db.session() as s:
        p = s.get(SyncPeer, peer_id)
        token, url = p.token, url or net.norm_url(p.url, app.cfg.sync_port)
    cert = cert or net.fetch_cert(url)
    c = http or net.pinned_client(url, cert)
    fp, nonce, key = net.cert_fp(cert), secrets.token_urlsafe(16), net.token_hash(token).encode()
    r = c.post("/sync/rekey", json={"device_id": app.identity.device_id, "nonce": nonce,
                                    "proof": net.mac(key, "rekey", nonce, fp)})
    r.raise_for_status()
    d = r.json()
    if not net.same(str(d.get("proof", "")), net.mac(key, "rekey-ok", nonce, fp)):
        raise PairError("главный компьютер не подтвердил себя")
    with app.db.session() as s:
        p = s.get(SyncPeer, peer_id)
        p.url, p.token, p.cert = net.norm_url(p.url, app.cfg.sync_port), d["token"], cert


def backup_db(app: App, tag: str) -> Path:
    """Consistent copy of the live SQLite db (WAL-safe backup API) next to it."""
    import sqlite3

    dst = app.cfg.data_dir / f"hearth.db.{tag}-{now_ms()}.bak"
    src = sqlite3.connect(app.cfg.db_path)
    try:
        out = sqlite3.connect(dst)
        with out:
            src.backup(out)
        out.close()
    finally:
        src.close()
    return dst


class PairError(Exception):
    pass


class SyncClient:
    def __init__(self, app: App, peer_id: str, http: httpx.Client | None = None):
        self.app = app
        with app.db.session() as s:
            p = s.get(SyncPeer, peer_id)
            self.peer_id, self.url, self.token, cert = p.device_id, p.url, p.token, p.cert
        if http is None and not cert:
            raise PairError("нет сертификата главного компьютера")  # never fall back to an unencrypted connection
        self.http = http or net.pinned_client(self.url, cert, timeout=httpx.Timeout(30, connect=8, read=120))
        self.http.headers["Authorization"] = f"Bearer {self.token}"
        self.lock = threading.Lock()

    def reach(self) -> None:
        """hello at the last address; unreachable → look for the hub in this network (its Wi-Fi address changes),
        then the address given at pairing again (Tailscale, after leaving home). Found ones are not stored."""
        try:
            self.hello()
            return
        except httpx.TransportError as e:
            err = e
        found = net.discover(net.token_hash(self.token), self.app.cfg.sync_port)
        for u in dict.fromkeys(x for x in (found, self.url) if x):
            self.http.base_url = u
            try:
                self.hello()
                return
            except httpx.TransportError as e:
                err = e
        raise err

    # ------------------------------------------------------------ steps
    def hello(self) -> dict:
        r = self.http.get("/sync/hello")
        r.raise_for_status()
        return r.json()

    def push(self, rep: SyncReport) -> None:
        while True:
            with self.app.db.session() as s:
                cur = s.get(SyncPeer, self.peer_id).pushed_seq
                ops, last = store.ops_after(s, cur, exclude_device=self.peer_id)
            if last == cur:
                return
            if ops:
                r = self.http.post("/sync/push", json={"ops": ops})
                r.raise_for_status()
                rep.pushed += len(ops)
            with self.app.db.session() as s:
                s.get(SyncPeer, self.peer_id).pushed_seq = last

    def pull(self, rep: SyncReport) -> None:
        while True:
            with self.app.db.session() as s:
                cur = s.get(SyncPeer, self.peer_id).pulled_seq
            r = self.http.post("/sync/pull", json={"since": cur})
            r.raise_for_status()
            d = r.json()
            with self.app.db.session() as s:
                store.apply_ops(s, d["ops"], self.app.hlc, self.app.cfg.lib_root)
                s.get(SyncPeer, self.peer_id).pulled_seq = d["next"]
            rep.pulled += len(d["ops"])
            if d["done"] or d["next"] == cur:
                # one more empty pull confirms the cursor to the hub (its file GC waits for that)
                if d["ops"]:
                    self.http.post("/sync/pull", json={"since": d["next"], "limit": 1})
                return

    def reconcile(self, rep: SyncReport) -> None:
        r = self.http.post("/sync/reconcile")
        r.raise_for_status()
        rep.merged = r.json()["merged"]

    def sync_covers(self, rep: SyncReport) -> None:
        import hashlib

        from ..db.models import Cover

        cdir = self.app.cfg.covers_dir
        with self.app.db.session() as s:
            missing = store.missing_covers(s, cdir)
            have = {c.hash: c.path_rel for c in s.scalars(select(Cover)) if c.path_rel and (cdir / c.path_rel).exists()}
        for h, rel in missing:
            try:
                r = self.http.get(f"/sync/cover/{h}")
                if r.status_code != 200:
                    continue  # the hub lacks it too; another device will bring it
                if hashlib.sha256(r.content).hexdigest() != h:
                    raise RuntimeError("hash mismatch")
                dst = cdir / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_bytes(r.content)
                rep.covers += 1
            except Exception as e:
                rep.errors.append(f"cover {h[:8]}: {e}")
        hashes = list(have)
        for i in range(0, len(hashes), 500):
            r = self.http.post("/sync/covers/wanted", json={"hashes": hashes[i:i + 500]})
            r.raise_for_status()
            for h in r.json()["wanted"]:
                r2 = self.http.put(f"/sync/cover/{h}", content=(cdir / have[h]).read_bytes())
                if r2.status_code == 200:
                    rep.covers += 1
                else:
                    rep.errors.append(f"cover upload {h[:8]}: HTTP {r2.status_code}")

    def sync_extras(self, rep: SyncReport) -> None:
        """Artist photos and Genius answers both ways (owner 2026-12-21): what one device of the owner could get,
        the other has too — Genius may refuse one of them. The newer one wins; photos come only with photos on."""
        from ..library import artist_photos as ap
        from .server import genius_index, genius_put, genius_rows

        r = self.http.get("/sync/extras/index")
        if r.status_code in (403, 404):  # another user's device / a hub from before this
            return
        r.raise_for_status()
        theirs = r.json()
        mine = ap.sync_index(self.app)
        for fname, at in (theirs.get("photos") or {}).items():
            if self.app.cfg.artist_photos and at > mine.get(fname, -1) + 1000 and ap.sync_name_ok(fname):
                g = self.http.get(f"/sync/extras/photo/{fname}")
                if g.status_code == 200 and ap.sync_write(self.app, fname, g.content, at):
                    rep.extras += 1
        for fname, at in mine.items():
            if at > (theirs.get("photos") or {}).get(fname, -1) + 1000:
                data = ap.sync_read(self.app, fname)
                if data and self.http.put(f"/sync/extras/photo/{fname}", params={"mtime": at}, content=data).status_code == 200:
                    rep.extras += 1
        g_theirs, g_mine = theirs.get("genius") or {}, genius_index(self.app)
        want = [k for k, at in g_theirs.items() if at > g_mine.get(k, -1)]
        for i in range(0, len(want), 100):
            g = self.http.post("/sync/extras/genius/get", json={"keys": want[i:i + 100]})
            g.raise_for_status()
            rep.extras += genius_put(self.app, g.json()["rows"])
        give = [k for k, at in g_mine.items() if at > g_theirs.get(k, -1)]
        for i in range(0, len(give), 100):
            p = self.http.post("/sync/extras/genius/put", json={"rows": genius_rows(self.app, give[i:i + 100])})
            p.raise_for_status()
            rep.extras += p.json()["stored"]

    def download_missing(self, rep: SyncReport) -> None:
        with self.app.db.session() as s:
            todo = [(f.sha256_audio, f.path_rel) for f in store.missing_files(s, self.app.cfg.lib_root, self.app.user_id)]
        for sha, rel in todo:
            try:
                self._download(sha, rel)
                rep.downloaded += 1
            except _NotOnHub:  # the hub lacks it too: another device will upload it; not a sync failure
                rep.unavailable += 1
            except Exception as e:  # keep going: one broken file must not block the rest
                rep.errors.append(f"download {rel}: {e}")

    def _download(self, sha: str, rel: str) -> None:
        part = self.app.cfg.staging_dir / "sync" / f"{sha}.part"
        part.parent.mkdir(parents=True, exist_ok=True)
        have = part.stat().st_size if part.exists() else 0
        headers = {"Range": f"bytes={have}-"} if have else {}
        with self.http.stream("GET", f"/sync/file/{sha}", headers=headers) as r:
            if r.status_code == 416:  # already complete
                pass
            elif r.status_code == 404:
                raise _NotOnHub(sha)
            elif r.status_code not in (200, 206):
                raise RuntimeError(f"HTTP {r.status_code}")
            else:
                mode = "ab" if r.status_code == 206 else "wb"
                with part.open(mode) as fh:
                    for chunk in r.iter_bytes(CHUNK):
                        fh.write(chunk)
        if audio_hash(part) != sha:
            part.unlink()
            raise RuntimeError("hash mismatch, will retry from scratch")
        dst = self.app.cfg.lib_root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(part, dst)

    def upload_wanted(self, rep: SyncReport) -> None:
        root = self.app.cfg.lib_root
        with self.app.db.session() as s:
            mine = {f.sha256_audio: f.path_rel for f in s.scalars(select(File).where(File.deleted.is_(False)))
                    if (root / f.path_rel).exists()}
        hashes = list(mine)
        for i in range(0, len(hashes), 500):
            r = self.http.post("/sync/files/wanted", json={"hashes": hashes[i:i + 500]})
            r.raise_for_status()
            for sha in r.json()["wanted"]:
                try:
                    self._upload(sha, root / mine[sha])
                    rep.uploaded += 1
                except Exception as e:
                    rep.errors.append(f"upload {mine[sha]}: {e}")

    def _upload(self, sha: str, path: Path) -> None:
        r = self.http.get(f"/sync/upload/{sha}")
        r.raise_for_status()
        off = r.json()["offset"]
        size = path.stat().st_size
        if off > size:
            off = 0  # stale part from something else; the hub rejects mismatched offsets anyway
        with path.open("rb") as fh:
            fh.seek(off)
            while off < size:
                data = fh.read(CHUNK * 4)
                r = self.http.put(f"/sync/upload/{sha}", params={"offset": off}, content=data)
                r.raise_for_status()
                off = r.json()["offset"]
        r = self.http.post(f"/sync/upload/{sha}/done")
        r.raise_for_status()

    def remove_deleted(self, rep: SyncReport) -> None:
        """Tombstones came from the hub, so the hub already knows: drop our copies right away."""
        with self.app.db.session() as s:
            for f in store.orphan_files(s):
                if store.tombstone_seq(s, f.sha256_audio) and (self.app.cfg.lib_root / f.path_rel).exists():
                    store.remove_file(self.app.cfg.lib_root, f)
                    rep.removed += 1

    # ------------------------------------------------------------ whole round
    def run_once(self) -> SyncReport:
        rep = SyncReport()
        with self.lock:
            try:
                self.push(rep)
                self.reconcile(rep)
                self.pull(rep)
                self.sync_covers(rep)
                try:
                    self.sync_extras(rep)
                except Exception as e:  # photos and descriptions are extras: the music syncs without them
                    log.info("sync extras: %r", e)
                self.upload_wanted(rep)
                self.download_missing(rep)
                self.remove_deleted(rep)
                err = "; ".join(rep.errors[:3]) or None
            except Exception as e:
                err = f"{type(e).__name__}: {e}"
                rep.errors.append(err)
            with self.app.db.session() as s:
                p = s.get(SyncPeer, self.peer_id)
                p.last_error = err
                if not rep.errors:
                    p.last_sync_at = now_ms()
        return rep
