"""2026-12-22: «Проверить» → «Найденное»: asked for again, the same version was offered twice; what each answer does."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from hearth.api.app import create_app
from hearth.db.models import IngestItem, Track
from hearth.ingest import offers
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest, new_item

from .conftest import make_mp3
from .test_ingest_pipeline import FakeSource, cand

CANON = dict(title="Song", artists=["Art", "Guest"], duration_ms=10_000, explicit=True)


@pytest.fixture
def env(app, tmp_path, monkeypatch):
    class Env:
        files: dict = {}

        def add(self, cid, freq=500, artists=("Art",)):
            self.files[cid] = (make_mp3(tmp_path / f"{cid}.mp3", "x", "y", secs=10, freq=freq), cand(cid, "Song", list(artists), 10_000))

        def ask(self, **kw):
            return self.run(new_item(app, "q", canon=Canon(**CANON), **kw))

        def run(self, iid):
            return self.ing.run_item(iid)

        def items(self, *st):
            with app.db.session() as s:
                return [i for i in s.scalars(select(IngestItem)).all() if not st or i.status in st]

        def tracks(self):
            with app.db.session() as s:
                return s.scalars(select(Track).where(Track.deleted.is_(False))).all()
    e = Env()
    e.files = {}
    e.ing = Ingest(app, sources=[FakeSource(e.files)])
    monkeypatch.setattr(e.ing, "complete", lambda c: c)
    api = create_app(app, start_workers=False)
    api.state.ingest.ingest = e.ing
    e.c = TestClient(api)
    e.add("v1")
    return e


def test_asked_again_one_offer_is_left(app, env):
    first = env.ask()
    assert first.status == "review"
    second = env.ask()
    assert [i.id for i in env.items()] == [second.id] and second.status == "review"
    assert second.candidate_json["again"]["found"] == "same" and Path(second.staged_path).exists()
    assert not (app.cfg.staging_dir / first.id).exists()
    assert env.c.post(f"/ingest/{second.id}/accept").json()["status"] == "done" and len(env.tracks()) == 1


def test_waiting_offer_survives_a_search_that_found_nothing(app, env):
    env.ask()
    gone = env.files.pop("v1")
    it = env.ask()  # the source has nothing now
    assert it.status == "review" and len(env.items()) == 1 and it.candidate_json["again"]["found"] == "none"
    assert Path(it.staged_path).exists() and env.c.get(f"/ingest/{it.id}/audio").status_code == 200
    env.files["v1"] = gone
    assert env.c.post(f"/ingest/{it.id}/accept").json()["status"] == "done"


def test_look_again_finds_the_right_one_and_the_offer_goes(app, env):
    old = env.ask()
    iid = env.c.post(f"/ingest/{old.id}/again").json()["id"]
    assert env.c.post(f"/ingest/{old.id}/again").json()["id"] == iid  # pressed twice: one search
    assert {i.status for i in env.items()} == {"review", "queued"}  # the offer waits meanwhile
    env.add("v2", 700, ("Art", "Guest"))
    assert env.run(iid).status == "done"
    assert [i.status for i in env.items()] == ["done"] and len(env.tracks()) == 1


def test_taken_while_the_search_ran_no_second_copy(app, env):
    old = env.ask()
    iid = env.c.post(f"/ingest/{old.id}/again").json()["id"]
    find = env.ing.find

    def slow(*a, **k):
        out = find(*a, **k)
        assert env.c.post(f"/ingest/{old.id}/accept").json()["status"] == "done"
        return out
    env.ing.find = slow
    it = env.run(iid)
    assert it.status == "done" and it.candidate_json["already"] and len(env.tracks()) == 1


def test_refused_while_the_search_ran(app, env):
    old = env.ask()
    iid = env.c.post(f"/ingest/{old.id}/again").json()["id"]
    find = env.ing.find

    def slow(*a, **k):
        out = find(*a, **k)
        assert env.c.post(f"/ingest/{old.id}/reject").status_code == 200
        return out
    env.ing.find = slow
    assert env.run(iid).status == "rejected" and not env.items("review")


def test_refused_version_is_not_offered_again_until_asked(app, env):
    it = env.ask()
    assert env.c.post(f"/ingest/{it.id}/reject").json()["status"] == "rejected"
    assert env.c.delete("/ingest/history").json()["deleted"] == 1  # clearing the list does not forget the answer
    assert not (app.cfg.staging_dir / it.id).exists()
    again = env.ask()
    assert again.status == "not_found" and again.candidate_json["refused"] == 1 and "отклонённые" in again.reasons_json[-1]
    env.add("v3", 800)
    other = env.ask()  # another version of the song is still offered
    assert other.status == "review" and other.candidate_json["id"] == "v3"
    env.files.pop("v3")
    env.c.post(f"/ingest/{other.id}/reject")
    assert env.c.post(f"/ingest/{again.id}/retry?refused=true").json()["status"] == "queued"
    assert env.run(again.id).candidate_json["id"] == "v1"


def test_refusal_taken_back(app, env):
    it = env.ask()
    env.c.post(f"/ingest/{it.id}/reject")
    assert env.c.post(f"/ingest/{it.id}/restore").json()["status"] == "review"
    assert env.c.post(f"/ingest/{it.id}/restore").status_code == 409
    assert env.ask().candidate_json["again"]["found"] == "same"  # not remembered as refused
    it = env.items("review")[0]
    env.c.post(f"/ingest/{it.id}/reject")
    offers.tidy(app)  # a restart: its file is gone
    assert env.c.post(f"/ingest/{it.id}/restore").status_code == 409


def test_other_songs_and_replacements_are_apart(app, env):
    env.ask()
    tid = env.ing.import_file(make_mp3(Path(env.files["v1"][0]).with_name("own.mp3"), "Song", "Art", secs=10, freq=900),
                              Canon(title="Song (Live)", artists=["Art"]), 0.9)
    env.ask(replace_track_id=tid, origin="replace")
    assert len(env.items("review")) == 2


def test_doubles_from_before_become_one_at_start(app, env):
    a = env.ask()
    with app.db.session() as s:
        for n in ("x", "y"):
            s.add(IngestItem(id=n, user_id=app.user_id, query="q", origin="search", canon_json=a.canon_json, status="review", score=a.score,
                             candidate_json=a.candidate_json, created_at=a.created_at + 1, updated_at=1, asked_at=1))
    offers.tidy(app)
    assert len(env.items("review")) == 1
