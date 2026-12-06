"""Who may talk to the local API (2026-12-06). It listens on 127.0.0.1, but every site open in a browser on this
computer can send requests there too — it could read the library or say «yes» to a waiting pairing request.

The app window: Electron makes a random key per start, gives it to Core (HEARTH_UI_KEY) and adds it to each request
of its own window (electron/main.ts). With a key set nothing passes without it, except /health and a cover by its
sha256 (the desktop's media panel loads it itself, MPRIS artUrl; the hash cannot be guessed).
`hearth serve` by hand (no key): command-line tools pass, a browser page does not — it cannot add the header
(CORS does not allow it) and a foreign host name pointing here (DNS rebinding) is refused."""

from __future__ import annotations

import hmac
import os
import re

HEADER = b"x-hearth-key"
_OPEN = re.compile(r"/health|/covers/[0-9a-f]{64}")
LOCAL = {"127.0.0.1", "localhost", "[::1]"}


def allowed(scope: dict, key: str) -> bool:
    h = dict(scope.get("headers") or [])
    got = h.get(HEADER)
    if key:
        return got is not None and hmac.compare_digest(got, key.encode())
    if b"origin" not in h and b"sec-fetch-site" not in h:
        return True  # not a browser page
    host = h.get(b"host", b"").decode("latin-1").rsplit(":", 1)[0]
    return got is not None and host in LOCAL


class Guard:
    def __init__(self, app):
        self.app, self.key = app, os.environ.get("HEARTH_UI_KEY", "")

    async def __call__(self, scope, receive, send):
        kind = scope["type"]
        if (kind not in ("http", "websocket") or (kind == "http" and scope["method"] == "GET" and _OPEN.fullmatch(scope["path"]))
                or allowed(scope, self.key)):
            return await self.app(scope, receive, send)
        if kind == "websocket":
            await receive()
            return await send({"type": "websocket.close", "code": 1008})
        await send({"type": "http.response.start", "status": 403, "headers": [(b"content-type", b"text/plain")]})
        await send({"type": "http.response.body", "body": b"not from the Hearth window"})
