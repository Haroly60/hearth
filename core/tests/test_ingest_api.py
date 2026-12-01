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
