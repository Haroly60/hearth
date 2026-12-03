"""«Поток» refill: an empty / non-JSON answer must not reach the UI as a raw exception."""

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.db.models import HttpCache
from hearth.metadata import http as mhttp
from hearth.recs import engine, service


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(mhttp.time, "sleep", lambda s: None)


def client_with(app, bodies):
    c = mhttp.ApiClient(app.db, "test")
    calls = []

    def handler(req):
        calls.append(req.url)
        return httpx.Response(200, text=bodies[min(len(calls), len(bodies)) - 1])

    c.http = httpx.Client(transport=httpx.MockTransport(handler))
    return c, calls


@pytest.mark.parametrize("bad", ["", "<html>Bad gateway</html>"])
def test_bad_body_is_not_cached_and_raises_clear_error(app, bad):
    c, calls = client_with(app, [bad])
    with pytest.raises(mhttp.BadResponse):
        c.get_json("https://api.deezer.com/track/1")
    assert len(calls) == 4  # retried, bounded
    with app.db.session() as s:
        assert s.query(HttpCache).count() == 0


def test_bad_body_then_good_one(app):
    c, _ = client_with(app, ["", '{"id": 1}'])
    assert c.get_json("https://api.deezer.com/track/1") == {"id": 1}
    assert c.get_json("https://api.deezer.com/track/1") == {"id": 1}  # from the cache now


def test_broken_cached_body_is_fetched_again(app):
    with app.db.session() as s:
        s.merge(HttpCache(key="https://api.deezer.com/track/1", status=200, body="", fetched_at=mhttp.now_ms()))
    c, calls = client_with(app, ['{"id": 1}'])
    assert c.get_json("https://api.deezer.com/track/1") == {"id": 1}
    assert len(calls) == 1


class EmptyGraph(engine.Graph):
    def __init__(self):
        pass

    def artist_ids(self, taste):
        return {}


def test_empty_candidates_file_is_rebuilt(app):
    path = app.cfg.data_dir / "reports" / "recs_candidates.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("")  # an interrupted write
    assert engine.candidates(app, graph=EmptyGraph()) == []
    assert json.loads(path.read_text())["items"] == []


def test_failed_refill_gives_human_message_and_backs_off(app, monkeypatch):
    fl = service.FlowService(app)
    fl.used()

    def boom(self):
        raise json.JSONDecodeError("Expecting value", "", 0)

    monkeypatch.setattr(service.FlowService, "tick", boom)
    waits = [fl.run_once() for _ in range(5)]
    assert waits == [*service.RETRY_S, service.TICK_S, service.TICK_S]  # 3 growing tries, then calm
    st = fl.status()
    assert st["error"] == service.HUMAN_ERROR and "JSONDecodeError" not in st["error"]
    assert "JSONDecodeError" in st["error_detail"]
    fl.retry()  # «Повторить»: the tries start over
    assert fl.failures == 0
    monkeypatch.setattr(service.FlowService, "tick", lambda self: 0)
    assert fl.run_once() == service.TICK_S and fl.status()["error"] is None


def test_status_endpoint_never_shows_the_raw_exception(app):
    api = create_app(app, start_workers=False)
    api.state.flow.last_error = "JSONDecodeError: Expecting value: line 1 column 1 (char 0)"
    d = TestClient(api).get("/flow/status").json()
    assert d["error"] == service.HUMAN_ERROR
    assert d["error_detail"].startswith("JSONDecodeError")


# ---- Windows: the real cause of the «Expecting value: line 1 column 1» seen there

def test_candidates_with_non_cp1251_titles_are_utf8(app):
    from hearth import textio

    path = app.cfg.data_dir / "reports" / "recs_candidates.json"
    textio.write_json(path, {"at": mhttp.now_ms(), "items": [{"title": "東京 🎵 ёж"}]})
    assert path.read_bytes().decode("utf-8")  # not the ANSI code page
    assert engine.candidates(app, graph=EmptyGraph())[0]["title"] == "東京 🎵 ёж"


def test_failed_write_keeps_the_old_file(app, monkeypatch):
    from hearth import textio

    path = app.cfg.data_dir / "x.json"
    textio.write_json(path, {"ok": 1})


    with pytest.raises(TypeError):
        textio.write_json(path, {"bad": object()})
    assert textio.read_json(path) == {"ok": 1}


def test_old_ansi_file_is_still_read(tmp_path, monkeypatch):
    from hearth import textio

    p = tmp_path / "config.json"
    p.write_bytes('{"name": "Мой"}'.encode("cp1251"))
    monkeypatch.setattr(textio.locale, "getpreferredencoding", lambda do_setlocale=True: "cp1251")
    assert textio.read_json(p) == {"name": "Мой"}


def test_no_text_io_without_encoding_in_core():
    """Path.read_text()/write_text() without encoding = the ANSI code page on Windows: use hearth.textio."""
    import pathlib
    import re

    root = pathlib.Path(mhttp.__file__).parents[1]
    bad = [f"{f.relative_to(root)}:{i}" for f in root.rglob("*.py") if f.name != "textio.py"
           for i, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1)
           if re.search(r"\.(read_text|write_text)\((?![^)]*encoding)", line)]
    assert not bad, bad
