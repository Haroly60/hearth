"""An invitation carries every address of the friend's computer (owner 2026-12-07: code and address apart were unclear)."""

import pytest
from fastapi import HTTPException

from hearth.api.peers import PairBody, _connect
from hearth.metadata.http import ApiClient

from .conftest import make_mp3
from .test_friends import core, free_port  # noqa: F401


def invite(a) -> str:
    return a.app.pairing.new(a.app.user_id, "friend")[0]


def test_the_address_that_answers_is_used(core):  # noqa: F811
    a, b, other = (core(n, friends_enabled=True) for n in ("a", "b", "other"))
    # a closed port, our own computer, a stranger's Hearth at the same home address, then the friend
    urls = f"127.0.0.1:{free_port()} {b.url} {other.url} {a.url}"
    assert _connect(b.app, PairBody(url=urls, code=invite(a)), b.fr.pair, friend=True) == a.app.identity.device_id
    assert [f["name"] for f in b.fr.status()["friends"]] == ["a"]


def test_why_an_invitation_failed(core):  # noqa: F811
    b = core("b", friends_enabled=True)
    with pytest.raises(HTTPException, match="Tailscale"):
        _connect(b.app, PairBody(url=f"127.0.0.1:{free_port()} 127.0.0.2:{free_port()}", code="ABCDEFGH"), b.fr.pair, friend=True)
    with pytest.raises(HTTPException, match="отправь его другу"):
        _connect(b.app, PairBody(url=f"{b.url} 127.0.0.1:{free_port()}", code="ABCDEFGH"), b.fr.pair, friend=True)
    with pytest.raises(HTTPException) as e:
        _connect(b.app, PairBody(url="  ", code="ABCDEFGH"), b.fr.pair, friend=True)
    assert e.value.status_code == 422


def test_search_options_know_the_library(app, tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app
    from hearth.ingest.canon import Canon
    from hearth.ingest.pipeline import Ingest

    tid = Ingest(app, sources=[]).import_file(make_mp3(tmp_path / "a.mp3", "Song", "Artist"), Canon(title="Song", artists=["Artist"]), 0.9)

    def song(i, title):
        return {"id": i, "title": title, "duration": 100 + 20 * i, "artist": {"name": "Artist"}, "album": {"id": 7, "title": "LP"}}

    monkeypatch.setattr(ApiClient, "get_json", lambda *a, **k: {"data": [song(1, "Song"), song(2, "Song Two")]})
    with TestClient(create_app(app, start_workers=False)) as c:
        got = {o["title"]: o for o in c.get("/ingest/options", params={"q": "artist song"}).json()}
    assert got["Song"]["track_id"] == tid and got["Song"]["in_library"] and got["Song"]["album_id"] == 7
    assert got["Song Two"]["track_id"] is None and not got["Song Two"]["in_library"]
