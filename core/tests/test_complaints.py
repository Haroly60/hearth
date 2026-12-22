"""«Не та версия»: the complaint searches with the bad version left out, swaps the file, remembers the answer."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from hearth import complaints as C
from hearth.api.app import create_app
from hearth.db.models import Complaint, File, FlowCache, IngestItem, OpLog, Track
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest, Outcome, needs_censor_check, new_item
from hearth.ingest.scoring import AudioEvidence, Score
from hearth.ingest.sources.base import AudioCandidate

from .conftest import make_mp3


def cand(k: str, secs=3) -> AudioCandidate:
    src, i = k.split(":")
    return AudioCandidate(source=src, id=i, title="Song", artists=["Art"], duration_ms=secs * 1000,
                          url=f"https://example.org/{i}?sig=SECRET")


class Fake(Ingest):
    """find() over a fixed set of versions: {key: (frequency, seconds, score)}."""

    def __init__(self, app, tmp: Path, versions: dict):
        super().__init__(app, sources=[])
        self.tmp, self.versions, self.n, self.seen = tmp, versions, 0, []

    def complete(self, canon):
        return canon

    def find(self, canon, workdir, query="", download=True):
        self.seen.append(canon)
        excl = set(canon.extra.get("exclude") or [])
        d = canon.extra.get("pick") or canon.extra.get("prefer")
        keys = [C.key(d)] if d else [k for k in self.versions if k not in excl]
        self._cands = [(cand(k, self.versions[k][1]), Score(self.versions[k][2])) for k in keys]
        self._have = {}
        if not keys:
            return Outcome(canon, None, None, None, None, [])
        k = max(keys, key=lambda k: self.versions[k][2])
        freq, secs, value = self.versions[k]
        self.n += 1
        p = make_mp3(workdir / "0" / f"{self.n}.mp3", "Song", "Art", freq=freq, secs=secs)
        sc, ev = Score(1.0 if d else value, ["ок"]), AudioEvidence(duration_ms=secs * 1000)
        self._have[k] = (cand(k, secs), sc, p, ev)
        tried = [{"candidate": cand(k, secs).to_json(), "score": sc.value, "reasons": sc.reasons},
                 {"candidate": cand("youtube:err").to_json(), "error": f"OSError('{self.app.cfg.data_dir}/staging/x')"}]
        return Outcome(canon, cand(k, secs), sc, p, ev, tried)


def flow_track(app, ing, dz="77") -> str:
    iid = new_item(app, "Art - Song", origin="flow", canon=Canon(title="Song", artists=["Art"], duration_ms=3000, deezer_id=dz))
    it = ing.run_item(iid)
    assert it.status == "done", it.error
    return it.track_id


def state(app, cid):
    with app.db.session() as s:
        c = s.get(Complaint, cid)
        s.expunge(c)
        return c


def run(app, ing, cid):
    it = ing.run_item(state(app, cid).item_id)
    assert it.status != "failed", it.error
    return state(app, cid)


V = {"youtube:bad": (440, 3, 0.95), "youtube:b": (550, 3, 0.9), "soundcloud:c": (660, 3, 0.85)}


@pytest.fixture(autouse=True)
def no_net(monkeypatch):
    monkeypatch.setattr("hearth.ingest.pipeline.deezer_genre", lambda *a: None)
    monkeypatch.setattr("hearth.ingest.pipeline.Matcher", lambda app: type("M", (), {"enrich": lambda self, t: None})())


def test_cached_track_gets_another_file_and_stays_local(app, tmp_path):
    ing = Fake(app, tmp_path, V)
    tid = flow_track(app, ing)
    with app.db.session() as s:
        old = s.get(File, s.get(Track, tid).file_hash)
        old_path, old_hash = Path(old.path_rel), old.sha256_audio
        ops = s.query(OpLog).count()
    c = run(app, ing, C.create(app, tid, "other"))
    assert c.status == "found" and C.key(c.current_json) == "youtube:b"
    with app.db.session() as s:
        t = s.get(Track, tid)
        f = s.get(File, t.file_hash)
        assert t.preview and f.sha256_audio != old_hash and Path(f.path_rel).exists()
        assert not old_path.exists() and s.get(File, old_hash) is None
        assert s.get(FlowCache, tid).size == f.size
        assert s.query(OpLog).count() == ops  # nothing of the cache goes to the other devices


def test_no_searches_on_and_yes_is_remembered_for_the_song(app, tmp_path):
    from hearth.recs import cache

    ing = Fake(app, tmp_path, V)
    tid = flow_track(app, ing)
    cid = C.create(app, tid, "other")
    run(app, ing, cid)
    assert C.answer(app, ing, cid, False) == "searching"
    assert C.key(run(app, ing, cid).current_json) == "soundcloud:c"
    cache.evict(app, tid)
    with app.db.session() as s:
        assert s.get(Track, tid) is not None  # asked and not answered: it stays
    assert C.answer(app, ing, cid, True) == "good"
    with app.db.session() as s:
        assert not needs_censor_check(s, tid)
    cache.evict(app, tid)
    with app.db.session() as s:
        assert s.get(Track, tid) is None
    again = flow_track(app, ing)  # the song comes back to «Поток»
    canon = ing.seen[-1]
    assert canon.extra["prefer"]["id"] == "c" and canon.extra["exclude"] == ["youtube:b", "youtube:bad"]
    with app.db.session() as s:
        assert s.get(Track, again) is not None


def test_nothing_else_found_then_picked_by_hand(app, tmp_path):
    ing = Fake(app, tmp_path, {"youtube:bad": V["youtube:bad"], "youtube:b": V["youtube:b"]})
    tid = flow_track(app, ing)
    cid = C.create(app, tid, "other")
    run(app, ing, cid)
    C.answer(app, ing, cid, False)
    assert run(app, ing, cid).status == "not_found"
    shown = C.listing(app)[0]
    assert {v["key"]: v["refused"] for v in shown["versions"]} == {"youtube:bad": True, "youtube:b": True}
    C.pick(app, cid, "youtube:b")
    c = run(app, ing, cid)
    assert c.status == "found" and "youtube:b" not in c.exclude_json


def test_cut_track_needs_a_longer_version(app, tmp_path):
    ing = Fake(app, tmp_path, {"youtube:bad": (440, 3, 0.95), "youtube:same": (500, 3, 0.94), "youtube:long": (550, 8, 0.85)})
    tid = flow_track(app, ing)
    c = run(app, ing, C.create(app, tid, "short"))
    assert c.status == "found" and C.key(c.current_json) == "youtube:long"
    assert c.exclude_json == ["youtube:bad", "youtube:same"]


def test_the_same_file_under_another_link_is_refused(app, tmp_path):
    ing = Fake(app, tmp_path, {"youtube:bad": (440, 3, 0.95), "youtube:copy": (440, 3, 0.94)})
    c = run(app, ing, C.create(app, flow_track(app, ing), "other"))
    assert c.status == "not_found" and "той же проблемой" in c.message


def test_unsure_version_waits_for_the_user(app, tmp_path):
    ing = Fake(app, tmp_path, {"youtube:bad": (440, 3, 0.95), "youtube:b": (550, 3, 0.6)})
    tid = flow_track(app, ing)
    with app.db.session() as s:
        old = s.get(Track, tid).file_hash
    cid = C.create(app, tid, "wrong")
    assert run(app, ing, cid).status == "review"
    with app.db.session() as s:
        assert s.get(Track, tid).file_hash == old
    assert C.answer(app, ing, cid, True) == "good"
    with app.db.session() as s:
        assert s.get(Track, tid).file_hash != old


def test_library_track_keeps_its_old_file_until_cleanup(app, tmp_path):
    ing = Fake(app, tmp_path, V)
    tid = ing.import_file(make_mp3(tmp_path / "own.mp3", "Song", "Art", freq=300), Canon(title="Song", artists=["Art"]), 1)
    with app.db.session() as s:
        own = app.cfg.lib_root / s.get(File, s.get(Track, tid).file_hash).path_rel
    before = own.read_bytes()
    assert run(app, ing, C.create(app, tid, "other")).status == "found"
    assert own.read_bytes() == before
    with app.db.session() as s:
        assert not s.get(Track, tid).preview


def test_crash_before_the_search_is_not_searching_forever(app, tmp_path, monkeypatch):
    ing = Fake(app, tmp_path, V)
    cid = C.create(app, flow_track(app, ing), "other")
    monkeypatch.setattr(ing, "complete", lambda c: 1 / 0)
    assert ing.run_item(state(app, cid).item_id).status == "failed"
    assert state(app, cid).status == "not_found"


def test_report_only_in_beta_mode_and_without_private_data(app, tmp_path):
    ing = Fake(app, tmp_path, V)
    cid = C.create(app, flow_track(app, ing), "other")
    run(app, ing, cid)
    assert C.report(app)["complaints"] == []
    C.close(app, cid)
    app.cfg.beta_tester = True
    cid = C.create(app, flow_track(app, ing, "78"), "censor", "silence", "на припеве", 61_000)
    run(app, ing, cid)
    C.answer(app, ing, cid, True) if state(app, cid).status in ("found", "review") else None
    r = C.report(app)
    text = json.dumps(r, ensure_ascii=False)
    assert len(r["complaints"]) == 1 and r["complaints"][0]["at_ms"] == 61_000
    assert [x["what"] for x in r["complaints"][0]["log"]][:2] == ["first", "search"]
    for secret in (str(app.cfg.data_dir), str(Path.home()), "SECRET"):
        assert secret not in text
    # saved: the next report is empty until something new happens (owner 2026-12-11: a friend sent the same twice)
    c = TestClient(create_app(app, start_workers=False))
    assert c.post("/complaints/report/saved", json={"made_at": r["made_at"]}).json() == {"ok": True}
    assert c.get("/complaints/report").json()["complaints"] == []
    cid2 = C.create(app, flow_track(app, ing, "79"), "censor", "silence", None, 5_000)
    run(app, ing, cid2)
    assert [x["title"] for x in C.report(app)["complaints"]] == [state(app, cid2).title]


def test_api(app, tmp_path):
    ing = Fake(app, tmp_path, V)
    tid = flow_track(app, ing)
    c = TestClient(create_app(app, start_workers=False))
    assert c.post(f"/tracks/{tid}/complaint", json={"kind": "nonsense"}).status_code == 409
    cid = c.post(f"/tracks/{tid}/complaint", json={"kind": "censor", "detail": "stutter", "at_ms": 5}).json()["result"]
    row = c.get("/complaints").json()[0]
    assert row["id"] == cid and row["status"] == "searching" and row["track"]["id"] == tid
    assert c.get("/ingest").json() == []
    assert c.post(f"/complaints/{cid}/answer", json={"ok": True}).status_code == 409
    assert c.post(f"/complaints/{cid}/close").status_code == 200
    assert c.get("/complaints").json() == []
    with app.db.session() as s:
        assert s.query(IngestItem).filter_by(origin="complaint").one().status == "rejected"
    assert c.patch("/settings", json={"beta_tester": True}).json()["beta_tester"] is True
    assert c.get("/complaints/report").json()["complaints"] == []


def test_a_copied_data_dir_never_deletes_the_original_cache(app, tmp_path):
    from hearth.recs import cache

    ing = Fake(app, tmp_path, V)
    tid = flow_track(app, ing)
    other = make_mp3(tmp_path / "real" / "cache" / "flow" / "x.mp3", "Song", "Art")
    with app.db.session() as s:
        s.get(File, s.get(Track, tid).file_hash).path_rel = str(other)
    cache.evict(app, tid)
    with app.db.session() as s:
        assert s.get(Track, tid) is None
    assert other.exists()


def test_cached_track_without_its_file_is_dropped(app, tmp_path):
    from hearth.recs import cache

    ing = Fake(app, tmp_path, V)
    tid = flow_track(app, ing)
    assert cache.enforce(app) == 0
    with app.db.session() as s:
        Path(s.get(File, s.get(Track, tid).file_hash).path_rel).unlink()
    assert cache.enforce(app, {tid}) == 0  # the player has it queued
    assert cache.enforce(app) == 1


def test_cut_download_takes_the_same_link_again(app, tmp_path):
    """2026-12-08, «Привычка»: the file broke off, the version itself is whole — it is not refused but fetched anew."""
    ing = Fake(app, tmp_path, {"soundcloud:full": (440, 4, 0.95), "soundcloud:remix": (550, 15, 0.9)})
    tid = flow_track(app, ing)
    ing.versions["soundcloud:full"] = (440, 10, 0.95)
    with app.db.session() as s:
        it = s.query(IngestItem).filter_by(track_id=tid).one()
        it.candidate_json = {**it.candidate_json, "duration_ms": 10_000}
        it.canon_json = {**it.canon_json, "duration_ms": 10_000}
    cid = C.create(app, tid, "short")
    assert state(app, cid).exclude_json == ["soundcloud:full"]  # as the complaints made before this rule have it
    c = run(app, ing, cid)
    assert c.status == "found" and C.key(c.current_json) == "soundcloud:full" and c.exclude_json == []
    with app.db.session() as s:
        assert s.get(Track, tid).duration_ms > 9000
    C.answer(app, ing, cid, False)  # whole now and still wrong: the version itself
    assert C.key(run(app, ing, cid).current_json) == "soundcloud:remix"


def test_short_by_a_second_or_two_takes_the_store_length():
    """owner 2026-12-10: 121.4 s against the store's 123 s demanded ≥ 124.4 s and refused the right 123.4 s copy."""
    from types import SimpleNamespace

    c = SimpleNamespace(kind="short", exclude_json=[], detail=None, at_ms=None)
    canon = Canon(title="Song", artists=["Art"], duration_ms=123000)
    _, rule = C._rules(c, canon, None, 121400)
    assert 121400 < rule["min_ms"] <= 123000 - 500
    _, rule = C._rules(c, canon, None, 122800)  # as long as the store: the store's length is the short one
    assert rule["min_ms"] == 122800 + C.MORE_S * 1000


# ---- one song, one library track (owner 2026-12-22: THRILL PILL «Не еби мозги» twice on its album)

def _library_song(app, tmp_path, dz="77"):
    ing = Ingest(app, sources=[])
    return ing.import_file(make_mp3(tmp_path / "lib.mp3", "Song", "Art", freq=300),
                           Canon(title="Song", artists=["Art"], duration_ms=3000, deezer_id=dz), 1)


def _cached_twin(app, ing, dz="77"):
    """A cached copy of the same song that got in before the guard (two lanes at once)."""
    tid = flow_track(app, ing, dz=None)
    with app.db.session() as s:
        s.get(Track, tid).deezer_id = int(dz)
    return tid


def test_cache_does_not_fetch_a_second_copy_of_a_known_song(app, tmp_path):
    lib = _library_song(app, tmp_path)
    ing = Fake(app, tmp_path, V)
    assert flow_track(app, ing) == lib
    with app.db.session() as s:
        assert s.query(Track).filter(Track.deleted.is_(False)).count() == 1


def test_kept_cached_copy_folds_into_the_library_track(app, tmp_path):
    from hearth.db.models import Like
    from hearth.recs import cache

    lib = _library_song(app, tmp_path)
    ing = Fake(app, tmp_path, V)
    twin = _cached_twin(app, ing)
    with app.db.session() as s:
        lib_file = s.get(Track, lib).file_hash
        app.writer(s).upsert(Like, {"user_id": app.user_id, "track_id": twin}, value=1, hlc=app.hlc.now())
    assert cache.promote(app, twin) == lib
    with app.db.session() as s:
        live = s.query(Track).filter(Track.deleted.is_(False)).all()
        assert [t.id for t in live] == [lib]
        assert live[0].file_hash == lib_file  # nothing said about the versions: the library's file stays
        assert s.get(Track, twin).merged_into == lib
        assert s.get(Like, (app.user_id, lib)).value == 1


def test_confirmed_version_of_a_cached_copy_goes_to_the_library_track(app, tmp_path):
    from hearth.recs import cache

    lib = _library_song(app, tmp_path)
    ing = Fake(app, tmp_path, V)
    twin = _cached_twin(app, ing)
    cid = C.create(app, twin, "other")
    assert run(app, ing, cid).status == "found"
    assert C.answer(app, ing, cid, True) == "good"
    with app.db.session() as s:
        good = s.get(Track, twin).file_hash
    assert cache.promote(app, twin) == lib
    with app.db.session() as s:
        assert [t.id for t in s.query(Track).filter(Track.deleted.is_(False))] == [lib]
        assert s.get(Track, lib).file_hash == good
        assert state(app, cid).track_id == lib
