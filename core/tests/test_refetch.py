"""▶ on a library track whose file was deleted from the disk (owner 2026-12-20, Платина «На грязном (Диана)»)."""

import os

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from hearth.api.app import create_app
from hearth.db.models import File, ImportSource, IngestItem, Like, Track
from hearth.ingest.pipeline import Ingest
from hearth.library.scanner import scan
from hearth.sync.service import SyncService

from .conftest import make_mp3
from .test_ingest_pipeline import FakeSource, cand
from .test_sync import connect, mk


def lib(app, tmp_path, keep_original=False):
    """A track in the library, its file gone → (track id, its path, its hash)."""
    src = make_mp3(tmp_path / "music/a.mp3", "Song", "Art", "Alb", secs=10, freq=300)
    scan(app, tmp_path / "music")
    with app.db.session() as s:
        t = s.scalars(select(Track)).one()
        app.writer(s).create(Like, user_id=app.user_id, track_id=t.id, value=1, hlc=app.hlc.now())
        path = app.cfg.lib_root / s.get(File, t.file_hash).path_rel
        out = t.id, path, t.file_hash
    path.unlink()
    if not keep_original:
        src.unlink()
    return out


def ingest(app, monkeypatch, files):
    i = Ingest(app, sources=[FakeSource(files)])
    monkeypatch.setattr(i, "complete", lambda c: c)
    return i


@pytest.fixture
def ask(app):
    with TestClient(create_app(app, start_workers=False)) as c:
        yield lambda tid, **kw: c.post("/listen/prepare", json={"deezer_ids": [-5], "track_id": tid, **kw}).json()[0]


def queued(app):
    with app.db.session() as s:
        return list(s.scalars(select(IngestItem.id).where(IngestItem.status == "queued")))


def test_found_again_under_the_same_track(app, ask, monkeypatch, tmp_path):
    tid, _, old = lib(app, tmp_path)
    assert ask(tid)["status"] == "queued"
    assert ask(tid)["status"] == "queued"
    [iid] = queued(app)  # asked every 0.7 s, searched once
    f = make_mp3(tmp_path / "new.mp3", "x", "y", secs=10, freq=700)
    it = ingest(app, monkeypatch, {"n": (f, cand("n", "Song", ["Art"], 10_000))}).run_item(iid)
    assert it.status == "done", it.reasons_json
    r = ask(tid)
    assert r["status"] == "ready" and r["track"]["id"] == tid and not r["track"]["preview"]
    with app.db.session() as s:
        t = s.scalars(select(Track)).one()
        assert t.file_hash != old and (app.cfg.lib_root / s.get(File, t.file_hash).path_rel).exists()
        assert s.get(Like, (app.user_id, tid)).value == 1


def test_the_very_same_file_comes_back_to_its_place(app, ask, monkeypatch, tmp_path):
    tid, path, old = lib(app, tmp_path)
    ask(tid)
    with app.db.session() as s:  # the web has the same upload the library had
        f = make_mp3(tmp_path / "same.mp3", "Song", "Art", "Alb", secs=10, freq=300)
    it = ingest(app, monkeypatch, {"n": (f, cand("n", "Song", ["Art"], 10_000))}).run_item(queued(app)[0])
    assert it.status == "done", it.reasons_json
    with app.db.session() as s:
        assert s.scalars(select(Track)).one().file_hash == old
    assert path.exists() and ask(tid)["status"] == "ready"


def test_original_in_the_music_folder_is_enough(app, ask, monkeypatch, tmp_path):
    tid, path, _ = lib(app, tmp_path, keep_original=True)
    ask(tid)
    assert ingest(app, monkeypatch, {}).run_item(queued(app)[0]).status == "done"  # nothing searched
    assert path.exists() and ask(tid)["track"]["id"] == tid


def test_changed_original_is_not_taken_for_the_file(app, ask, monkeypatch, tmp_path):
    tid, path, _ = lib(app, tmp_path, keep_original=True)
    with app.db.session() as s:
        src = s.scalars(select(ImportSource.source_path)).one()
    os.unlink(src)
    make_mp3(tmp_path / "music/a.mp3", "Other", "Else", secs=10, freq=900)
    ask(tid)
    assert ingest(app, monkeypatch, {}).run_item(queued(app)[0]).status == "not_found"
    assert not path.exists()


def test_nothing_found_is_said_and_searched_again_when_turned_on_again(app, ask, monkeypatch, tmp_path):
    from hearth.db.ops import now_ms

    tid, _, _ = lib(app, tmp_path)
    at = now_ms()
    ask(tid, asked_at=at)
    ingest(app, monkeypatch, {}).run_item(queued(app)[0])
    assert ask(tid, asked_at=at)["status"] == "not_found"
    assert not queued(app)
    assert ask(tid, asked_at=now_ms() + 1)["status"] == "queued"
    assert len(queued(app)) == 1


def test_from_the_catalog_it_is_not_ready_without_its_file(app, monkeypatch, tmp_path):
    """«В интернете» found the library's own track and answered «ready» for a file that is not there."""
    tid, _, _ = lib(app, tmp_path)
    with app.db.session() as s:
        s.get(Track, tid).deezer_id = 1094654322
    with TestClient(create_app(app, start_workers=False)) as c:
        assert c.post("/listen/prepare", json={"deezer_ids": [1094654322]}).json()[0]["status"] == "queued"


def test_paired_takes_it_from_the_main_computer_or_leaves_the_track_alone(monkeypatch, tmp_path):
    hub, node = mk(tmp_path, "pc"), mk(tmp_path, "laptop")
    hub.cfg.role = "hub"
    sync = connect(hub, node)
    src = make_mp3(tmp_path / "m/a.mp3", "Song", "Art", "Alb", secs=10, freq=300)
    scan(node, tmp_path / "m")
    assert not sync.run_once().errors
    src.unlink()
    with node.db.session() as s:
        t = s.scalars(select(Track)).one()
        tid, old, path = t.id, t.file_hash, node.cfg.lib_root / s.get(File, t.file_hash).path_rel
    path.unlink()
    svc = SyncService(node)
    svc._clients[sync.peer_id] = sync

    from hearth.library import refetch

    monkeypatch.setattr(sync, "reach", lambda: (_ for _ in ()).throw(OSError("off")))
    assert refetch.bring_back(node, tid) == "copy"  # the main computer is off: its file must not be replaced
    f = make_mp3(tmp_path / "new.mp3", "x", "y", secs=10, freq=700)
    with TestClient(create_app(node, start_workers=False)) as c:
        node.sync = svc
        c.post("/listen/prepare", json={"deezer_ids": [-5], "track_id": tid})
        ingest(node, monkeypatch, {"n": (f, cand("n", "Song", ["Art"], 10_000))}).run_item(queued(node)[0])
        r = c.post("/listen/prepare", json={"deezer_ids": [-5], "track_id": tid}).json()[0]
    assert r["status"] == "ready" and r["track"]["preview"] and r["track"]["id"] != tid
    with node.db.session() as s:
        assert s.get(Track, tid).file_hash == old

    monkeypatch.setattr(sync, "reach", lambda: None)
    assert refetch.bring_back(node, tid) == "here" and path.exists()
