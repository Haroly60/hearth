"""A site open in the browser must not reach the local API (2026-12-06)."""

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from hearth.api.app import create_app

SITE = {"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"}


def test_with_a_key_only_the_window_gets_in(app, monkeypatch):
    monkeypatch.setenv("HEARTH_UI_KEY", "k" * 64)
    c = TestClient(create_app(app, start_workers=False))
    assert c.get("/health").status_code == 200
    assert c.get("/covers/" + "0" * 64).status_code == 404  # open: the desktop's media panel loads it (MPRIS)
    for h in ({}, SITE, {"X-Hearth-Key": "wrong"}, {"Origin": "null"}):
        assert c.get("/library/tracks", headers=h).status_code == 403
        assert c.post("/peers/requests/x", json={"ok": True}, headers=h).status_code == 403
        with pytest.raises(WebSocketDisconnect), c.websocket_connect("/ws", headers=h):
            pass
    ok = {"X-Hearth-Key": "k" * 64, "Origin": "file://"}
    r = c.get("/library/tracks", headers=ok)
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "*"
    with c.websocket_connect("/ws", headers=ok):
        pass
    # the window's own JSON requests: the browser engine asks first, without the key
    pre = {"Origin": "file://", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"}
    assert c.options("/peers/code", headers=pre).status_code == 200


def test_without_a_key_tools_pass_and_pages_do_not(app, monkeypatch):
    monkeypatch.delenv("HEARTH_UI_KEY", raising=False)
    c = TestClient(create_app(app, start_workers=False))
    assert c.get("/library/tracks").status_code == 200
    assert c.get("/library/tracks", headers=SITE).status_code == 403
    assert c.get("/library/tracks", headers={"Sec-Fetch-Site": "no-cors"}).status_code == 403  # <img src>
    pre = {**SITE, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-hearth-key"}
    assert c.options("/library/tracks", headers=pre).status_code == 400  # a page cannot add the header
    own = {"X-Hearth-Key": "window", "Origin": "file://"}
    assert c.get("/library/tracks", headers={**own, "Host": "127.0.0.1:47800"}).status_code == 200
    assert c.get("/library/tracks", headers={**own, "Host": "evil.example"}).status_code == 403  # DNS rebinding
