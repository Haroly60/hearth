from pathlib import Path

import pytest
from sqlalchemy import select

from hearth.db.models import File, IngestItem, Like, Track
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest, new_item
from hearth.ingest.sources.base import AudioCandidate, Source
from hearth.library.probe import probe

from .conftest import make_mp3


class FakeSource(Source):
    name = "youtube"

    def __init__(self, files: dict[str, tuple[Path, AudioCandidate]]):
        self.files = files

    def available(self):
        return True

    def search(self, canon, limit=8):
        return [c for p, c in self.files.values()]

    def download(self, cand, dest):
        dest.mkdir(parents=True, exist_ok=True)
        src = self.files[cand.id][0]
        out = dest / src.name
        out.write_bytes(src.read_bytes())
        return out


def cand(cid, title, artists, dur, **kw):
    return AudioCandidate(source="youtube", id=cid, title=title, artists=artists, duration_ms=dur, official=True, bitrate=160, **kw)


@pytest.fixture
def ing(app, monkeypatch):
    def make(files):
        i = Ingest(app, sources=[FakeSource(files)])
        monkeypatch.setattr(i, "complete", lambda c: c)  # no network in tests
        return i
    return make


CANON = Canon(title="Song", artists=["Art", "Guest"], duration_ms=10_000, explicit=None, album="Alb")


def test_auto_import_original(app, ing, tmp_path):
    f = make_mp3(tmp_path / "a.mp3", "x", "y", secs=10)
    i = ing({"v1": (f, cand("v1", "Song", ["Art", "Guest"], 10_050))})
    iid = new_item(app, "Art, Guest - Song", canon=CANON)
    it = i.run_item(iid)
    assert it.status == "done", it.reasons_json
    with app.db.session() as s:
        t = s.get(Track, it.track_id)
        assert t.title == "Song" and t.artists_json == ["Art", "Guest"] and t.match_status == "auto"
        fl = s.get(File, t.file_hash)
        assert fl.format == "mp3"  # lossy kept as delivered
        assert probe(app.cfg.lib_root / fl.path_rel).codec == "mp3"
    assert not (app.cfg.staging_dir / iid).exists()


def test_cut_feat_goes_to_review_then_accept(app, ing, tmp_path):
    f = make_mp3(tmp_path / "b.mp3", "x", "y", secs=10, freq=500)
    i = ing({"v2": (f, cand("v2", "Song", ["Art"], 10_000))})
    iid = new_item(app, "q", canon=Canon(title="Song", artists=["Art", "Guest"], duration_ms=10_000, explicit=True))
    it = i.run_item(iid)
    assert it.status in ("review", "not_found")
    assert any("не хватает" in r for r in it.reasons_json)
    if it.status == "review":
        assert Path(it.staged_path).exists()
        assert i.accept(iid).status == "done"


def test_nothing_suitable_is_not_found(app, ing, tmp_path):
    f = make_mp3(tmp_path / "c.mp3", "x", "y", secs=10)
    i = ing({"v3": (f, cand("v3", "Song (Nightcore)", ["Someone"], 60_000))})
    it = i.run_item(new_item(app, "q", canon=CANON))
    assert it.status == "not_found"
    with app.db.session() as s:
        assert s.scalar(select(Track)) is None


def test_replace_keeps_track_identity(app, ing, tmp_path):
    from hearth.library.scanner import scan

    make_mp3(tmp_path / "lib/old.mp3", "Song", "Art", "Alb", secs=10, freq=300)
    scan(app, tmp_path / "lib")
    with app.db.session() as s:
        t = s.scalars(select(Track)).one()
        old_hash, tid = t.file_hash, t.id
        app.writer(s).create(Like, user_id=app.user_id, track_id=tid, value=1, hlc=app.hlc.now())
    f = make_mp3(tmp_path / "new.mp3", "x", "y", secs=10, freq=700)
    i = ing({"n": (f, cand("n", "Song", ["Art"], 10_000))})
    iid = new_item(app, "q", canon=Canon(title="Song", artists=["Art"], duration_ms=10_000, explicit=True), replace_track_id=tid)
    it = i.run_item(iid)
    assert it.status == "done" and it.track_id == tid
    with app.db.session() as s:
        t = s.get(Track, tid)
        assert t.file_hash != old_hash and t.explicit is True
        assert s.get(Like, (app.user_id, tid)).value == 1
        assert len(s.scalars(select(Track)).all()) == 1


def test_ingest_api_lists_items(app):
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app

    c = TestClient(create_app(app, start_workers=False))
    csv = "Track Name,Artist Name(s),Duration (ms),Explicit,ISRC\nSong,Art,10000,true,\nOther,B,5000,false,\n"
    assert c.post("/ingest/csv", content=csv, headers={"Content-Type": "text/plain"}).json() == {"queued": 2}
    items = c.get("/ingest").json()
    assert {i["query"] for i in items} == {"Art - Song", "B - Other"} and all(i["status"] == "queued" for i in items)
    with app.db.session() as s:
        assert s.scalar(select(IngestItem).where(IngestItem.origin == "csv")).canon_json["explicit"] is True


def test_canon_from_text_alone_is_never_auto(app, ing, tmp_path):
    f = make_mp3(tmp_path / "a.mp3", "x", "y", secs=10)
    i = ing({"v1": (f, cand("v1", "Song", ["Art", "Guest"], 10_050))})
    canon = Canon(title="Song", artists=["Art", "Guest"], duration_ms=10_000, source="text")
    it = i.run_item(new_item(app, "Art, Guest - Song", canon=canon))
    assert it.status == "review", (it.status, it.score)
