"""2026-12-08: a song that is in the library is not downloaded a second time."""

import pytest
from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.db.models import IngestItem, Track
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest, Outcome, new_item
from tests.conftest import make_mp3


@pytest.fixture
def lib(app, tmp_path, monkeypatch):
    ing = Ingest(app, sources=[])
    tid = ing.import_file(make_mp3(tmp_path / "a.mp3", "Song (feat. B)", "Artist"),
                          Canon(title="Song (feat. B)", artists=["Artist", "B"], isrc="AAA", deezer_id=None), 0.9)
    monkeypatch.setattr(ing, "complete", lambda c: c)
    ing.searched = 0

    def find(c, *a, **k):
        ing.searched += 1
        return Outcome(c, None, None, None, None, [])
    monkeypatch.setattr(ing, "find", find)
    return ing, tid


def ask(app, ing, origin="search", **c):
    canon = Canon(**{"title": "song", "artists": ["ARTIST"], "duration_ms": 3000, **c})
    return ing.run_item(new_item(app, "q", origin=origin, canon=canon))


def test_the_same_song_is_not_searched(app, lib):
    ing, tid = lib
    it = ask(app, ing)
    assert (it.status, it.track_id, it.replace_track_id, ing.searched) == ("done", None, tid, 0)
    assert ask(app, ing, title="Other name", isrc="aaa").status == "done"


def test_another_recording_is_searched(app, lib):
    ing, _ = lib
    for other in ({"title": "Song (Remix)"}, {"duration_ms": 9000}, {"isrc": "BBB"}, {"artists": ["Someone"]},
                  {"isrc": "AAA", "duration_ms": 60_000}):
        assert ask(app, ing, **other).status == "not_found", other
    assert ask(app, ing, origin="flow").status == "not_found"


def test_a_track_whose_file_is_gone_can_be_got_back(app, lib):
    ing, tid = lib
    for f in app.cfg.lib_root.rglob("*.mp3"):
        f.unlink()
    assert ask(app, ing).status == "not_found" and ing.searched == 1


def test_download_anyway_keeps_the_first_copy(app, lib):
    ing, tid = lib
    it = ask(app, ing)
    c = TestClient(create_app(app, start_workers=False))
    assert c.post(f"/ingest/{it.id}/next").json()["status"] == "queued"
    assert ing.run_item(it.id).status == "not_found" and ing.searched == 1
    with app.db.session() as s:
        assert not s.get(Track, tid).deleted and s.get(IngestItem, it.id).replace_track_id is None
