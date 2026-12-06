"""What both «свои устройства» (sync) and «друзья» stand on: this device's TLS certificate, clients that trust
exactly one known certificate, the pairing code's proofs, and finding known devices in the local network.

There is no CA: at pairing each side proves that it knows the code AND which certificate it sees, so a stranger
in the same Wi-Fi can neither read the traffic nor stand in the middle. Afterwards the certificate is pinned."""

from __future__ import annotations

import datetime
import hashlib
import hmac
import os
import secrets
import socket
import ssl
import threading
import time
from collections.abc import Callable, Iterable
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from ..context import App

_CERT_LOCK = threading.Lock()
# no 0/O, 1/I/L: the code is read off one screen and typed on another. 8 of 31 ≈ 40 bits behind scrypt
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
CODE_LEN = 8


# ---------------------------------------------------------------- certificate of this device

def own_cert(app: App) -> tuple[Path, Path]:
    """(certificate, private key), made once per device."""
    d = app.cfg.data_dir / "net"
    cert, key = d / "cert.pem", d / "key.pem"
    with _CERT_LOCK:
        if not (cert.exists() and key.exists()):
            d.mkdir(parents=True, exist_ok=True)
            _make_cert(cert, key)
    return cert, key


def _make_cert(cert: Path, key: Path) -> None:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    k = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "hearth")])  # nothing personal: anyone can see it
    c = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(k.public_key())
         .serial_number(x509.random_serial_number())
         # a wide window: a device with a wrong clock must still connect; trust comes from pinning, not from dates
         .not_valid_before(datetime.datetime(2020, 1, 1)).not_valid_after(datetime.datetime(2099, 1, 1))
         .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
         .add_extension(x509.SubjectKeyIdentifier.from_public_key(k.public_key()), critical=False)
         .sign(k, hashes.SHA256()))
    fd = os.open(key, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as fh:
        fh.write(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                 serialization.NoEncryption()))
    cert.write_bytes(c.public_bytes(serialization.Encoding.PEM))


def own_cert_pem(app: App) -> str:
    return own_cert(app)[0].read_text(encoding="ascii")


def cert_fp(pem: str) -> str:
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(pem)).hexdigest()


# ---------------------------------------------------------------- clients

def norm_url(text: str, port: int) -> str:
    """What the user typed («192.168.1.5», «http://pc:47801/») → https://host:port."""
    text = text.strip()
    u = urlsplit(text if "//" in text else "//" + text)
    if not u.hostname:
        raise ValueError("пустой адрес")
    return f"https://{u.hostname}:{u.port or port}"


def fetch_cert(url: str, timeout: float = 8) -> str:
    u = urlsplit(url)
    return ssl.get_server_certificate((u.hostname, u.port), timeout=timeout)


def pinned_client(url: str, cert_pem: str, token: str | None = None, timeout: httpx.Timeout | float = 20) -> httpx.Client:
    """Talks only to the holder of this very certificate, wherever the address leads."""
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.check_hostname = False  # addresses change; the certificate is the identity
    ctx.load_verify_locations(cadata=cert_pem)
    # trust_env=False: a system proxy must not see (or break) connections between own devices
    c = httpx.Client(base_url=url, verify=ctx, timeout=timeout, trust_env=False)
    if token:
        c.headers["Authorization"] = f"Bearer {token}"
    return c


# ---------------------------------------------------------------- proofs

def new_code() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(CODE_LEN))


def clean_code(code: str) -> str:
    return "".join(ch for ch in code.upper() if ch.isalnum())


def code_key(code: str, hub_fp: str) -> bytes:
    """Slow on purpose: a man in the middle gets one proof and 10 minutes to guess the code from it."""
    return hashlib.scrypt(clean_code(code).encode(), salt=b"hearth-pair-1|" + hub_fp.encode(), n=2**14, r=8, p=1, dklen=32)


def mac(key: bytes, *parts: str) -> str:
    # length-prefixed: ("ab", "c") and ("a", "bc") must differ
    msg = b"".join(len(p.encode()).to_bytes(4, "big") + p.encode() for p in parts)
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


def same(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# ---------------------------------------------------------------- finding known devices in the local network
# A question «is the holder of this secret here?» that only that device understands and answers: strangers see
# random bytes, and nobody is listed. The secret is the token's hash, known to both sides since pairing.

_ASK, _ANS = b"HRTH1?", b"HRTH1!"


def _tag(secret: str, what: str, nonce: bytes) -> bytes:
    return bytes.fromhex(mac(secret.encode(), what, nonce.hex()))[:16]


def answer(packet: bytes, secrets_: Iterable[str], port: int) -> bytes | None:
    if len(packet) != 38 or not packet.startswith(_ASK):
        return None
    nonce, tag = packet[6:22], packet[22:]
    for sec in secrets_:
        if hmac.compare_digest(_tag(sec, "ask", nonce), tag):
            return _ANS + _tag(sec, f"here:{port}", nonce) + port.to_bytes(2, "big")
    return None


def discover(secret: str, port: int, timeout: float = 1.5, to: str = "255.255.255.255") -> str | None:
    """https://ip:port of the known device in this network, or None."""
    nonce = secrets.token_bytes(16)
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sk:
            sk.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            sk.sendto(_ASK + nonce + _tag(secret, "ask", nonce), (to, port))
            end = time.monotonic() + timeout
            while (left := end - time.monotonic()) > 0:
                sk.settimeout(left)
                data, (ip, _) = sk.recvfrom(256)
                if len(data) != 24 or not data.startswith(_ANS):
                    continue
                p = int.from_bytes(data[22:], "big")
                if hmac.compare_digest(data[6:22], _tag(secret, f"here:{p}", nonce)):
                    return f"https://{ip}:{p}"
    except OSError:  # no network, timed out
        pass
    return None


class Responder:
    """Answers `discover` of known devices while the listener runs."""

    def __init__(self, host: str, port: int, known: Callable[[], list[str]]):
        self.port, self.known = port, known
        self._stop = threading.Event()
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            self.sock.bind((host, port))
        except OSError:
            self.sock.close()
            raise
        self.sock.settimeout(1)
        threading.Thread(target=self._loop, name="discovery", daemon=True).start()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                data, addr = self.sock.recvfrom(256)
                if len(data) == 38 and data.startswith(_ASK) and (out := answer(data, self.known(), self.port)):
                    self.sock.sendto(out, addr)
            except TimeoutError:
                continue
            except Exception:  # Windows reports an unreachable asker as an error on our socket
                if self._stop.wait(0.2):
                    break
        self.sock.close()

    def stop(self) -> None:
        self._stop.set()
