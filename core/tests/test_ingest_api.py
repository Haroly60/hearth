from fastapi.testclient import TestClient

from hearth.api.app import create_app
from hearth.db.models import IngestItem, Track
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest, new_item

from .conftest import make_mp3


def test_search_further_drops_wrong_find_and_excludes_it(app, tmp_path):
    c = TestClient(create_app(app, start_workers=False))
    p = make_mp3(tmp_path / "x/a.mp3", "Song", "Art", "", 400)
    canon = Canon(title="Song", artists=["Art"])
    tid = Ingest(app, sources=[]).import_file(p, canon, 0.9)
    iid = new_item(app, "Art - Song", canon=canon, status="done")
    with app.db.session() as s:
        it = s.get(IngestItem, iid)
        it.track_id = tid
        it.candidate_json = {"source": "youtube", "id": "abc", "title": "Song (wrong)"}
    r = c.post(f"/ingest/{iid}/next")
    assert r.status_code == 200 and r.json()["status"] == "queued"
    with app.db.session() as s:
        assert s.get(Track, tid).deleted
        assert s.get(IngestItem, iid).canon_json["extra"]["exclude"] == ["youtube:abc"]
    assert tid not in {t["id"] for t in c.get("/library/tracks").json()}


def test_history_clear_keeps_running_and_flow(app):
    c = TestClient(create_app(app, start_workers=False))
    for st in ("done", "not_found", "rejected", "queued"):
        new_item(app, f"q {st}", status=st)
    new_item(app, "flow one", origin="flow", status="done")
    assert len(c.get("/ingest").json()) == 4  # «Поток» downloads are not in the search history
    assert c.delete("/ingest/history").json()["deleted"] == 3
    assert [i["status"] for i in c.get("/ingest?flow=true").json()] in (["done", "queued"], ["queued", "done"])


def test_censor_check_queues_sensitive_library_tracks_once(app, tmp_path):
    from hearth.db.models import Lyrics

    c = TestClient(create_app(app, start_workers=False))
    ing = Ingest(app, sources=[])
    swear = ing.import_file(make_mp3(tmp_path / "a.mp3", "Барыга", "Art", "", 400), Canon(title="Барыга", artists=["Art"]), 0.9)
    calm = ing.import_file(make_mp3(tmp_path / "b.mp3", "Дождь", "Art", "", 500), Canon(title="Дождь", artists=["Art"]), 0.9)
    with app.db.session() as s:
        s.add(Lyrics(track_id=swear, kind="synced", source="lrclib", lrc_text="[00:08.15] Мой барыга сказал\n[00:12.14] дальше"))
        s.add(Lyrics(track_id=calm, kind="synced", source="lrclib", lrc_text="[00:08.15] просто дождь\n"))
    assert c.post("/library/censor-check").json() == {"queued": 1}
    assert c.post("/library/censor-check").json() == {"queued": 0}  # not twice
    assert c.get("/library/censor-check").json()["total"] == 1
    assert c.post(f"/tracks/{calm}/censor-check").status_code == 200  # one track on request, whatever its lyrics


def test_listen_failure_is_reported_not_retried_at_every_poll(app):
    """Windows 2026-12-05: a failing track was queued again at every 2 s poll — the player never heard «failed»
    and the album did not go on to the next track."""
    from hearth.db.models import IngestItem
    from hearth.db.ops import now_ms

    c = TestClient(create_app(app, start_workers=False))
    iid = new_item(app, "a - b", origin="listen", canon=Canon(title="b", artists=["a"], extra={"listen_dz": 77}))
    with app.db.session() as s:
        it = s.get(IngestItem, iid)
        it.status, it.error, it.updated_at = "failed", "boom", now_ms()
    r = c.post("/listen/prepare", json={"deezer_ids": [77], "source": "deezer", "album_id": 1}).json()
    assert r[0]["status"] == "failed"
    with app.db.session() as s:
        assert s.query(IngestItem).filter(IngestItem.origin == "listen").count() == 1
