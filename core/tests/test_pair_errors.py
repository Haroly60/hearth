import socket

import httpx

from hearth.api.peers import why


def wrapped(cause):
    try:
        try:
            raise cause
        except OSError as e:
            raise httpx.ConnectError("failed") from e
    except httpx.ConnectError as e:
        return e


def test_why():
    dns = socket.gaierror(11001, "getaddrinfo failed")
    assert "Share" in why(dns, "pc.tail1.ts.net", True)
    assert "Share" in why(wrapped(dns), "pc.tail1.ts.net", True)
    assert "один аккаунт" in why(dns, "pc.tail1.ts.net", False)
    assert "опечатки" in why(dns, "pc", True)
    assert "запущен" in why(ConnectionRefusedError(10061, "x"), "10.0.0.2", True)
    assert "брандмауэр" in why(TimeoutError("timed out"), "10.0.0.2", False)
    assert "брандмауэр" in why(httpx.ConnectTimeout("x"), "10.0.0.2", False)
    assert "boom" in why(ValueError("boom"), "10.0.0.2", False)
