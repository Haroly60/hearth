"""Search imports at once; the version comparison runs afterwards (origin «verify») and swaps the file only when a
version is clearly better than the imported one as the comparison scored it."""

from pathlib import Path

from hearth.db.models import IngestItem, Track
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest, Outcome, queue_verify
from hearth.ingest.scoring import Score
from hearth.ingest.sources.base import AudioCandidate
from hearth.ingest.worker import IngestWorker
from tests.conftest import make_mp3


def _setup(app, tmp_path: Path):
    ing = Ingest(app, sources=[])
    canon = Canon(title="Song", artists=["Artist"], duration_ms=3000, source="deezer", extra={"sensitive": True})
    tid = ing.import_file(make_mp3(tmp_path / "a.mp3", "Song", "Artist", freq=440), canon, 0.9)
    with app.db.session() as s:
        f0 = s.get(Track, tid).file_hash
    vid = queue_verify(app, canon, tid, "youtube:A", 0.9)
    with app.db.session() as s:
        canon = Canon.from_json(s.get(IngestItem, vid).canon_json)  # as run_item sees it
    return ing, canon, tid, f0, vid


def _out(canon, tmp_path, key, value, tried):
    src, cid = key.split(":")
    staged = make_mp3(tmp_path / "stage" / "0" / "b.mp3", "Song", "Artist", freq=660)
    c = AudioCandidate(source=src, id=cid, title="Song", artists=["Artist"], duration_ms=3000)
    return Outcome(canon, c, Score(value), staged, None, tried)


def _cand(key):
    src, cid = key.split(":")
    return {"source": src, "id": cid}


def test_censored_import_is_replaced(app, tmp_path):
    ing, canon, tid, f0, vid = _setup(app, tmp_path)
    ing._set(vid, staged_path=str(tmp_path / "stage" / "0" / "b.mp3"), score=0.87)
    tried = [{"candidate": _cand("youtube:A"), "score": 0.4}, {"candidate": _cand("hitparad:B"), "score": 0.87}]
    out = _out(canon, tmp_path, "hitparad:B", 0.87, tried)
    it = ing._verified(vid, canon, out, tmp_path / "stage")
    assert it.status == "done"
    with app.db.session() as s:
        t = s.get(Track, tid)
        assert t.file_hash != f0 and not t.deleted


def test_clean_import_is_kept(app, tmp_path):
    ing, canon, tid, f0, vid = _setup(app, tmp_path)
    tried = [{"candidate": _cand("youtube:A"), "score": 0.9}, {"candidate": _cand("hitparad:B"), "score": 0.87}]
    out = _out(canon, tmp_path, "hitparad:B", 0.87, tried)
    it = ing._verified(vid, canon, out, tmp_path / "stage")
    assert it.status == "done" and "не лучше" in it.reasons_json[0]
    with app.db.session() as s:
        assert s.get(Track, tid).file_hash == f0


def test_verify_runs_after_everything_else(app, tmp_path):
    from hearth.ingest.pipeline import new_item

    _, canon, _, _, vid = _setup(app, tmp_path)
    flow = new_item(app, "x", origin="flow")
    user = new_item(app, "y", origin="search")
    w = IngestWorker(app)
    assert w._next() == user
    w.ingest._set(user, status="done")
    assert w._next() == flow
    w.ingest._set(flow, status="done")
    assert w._next() == vid


# ---- 2026-12-05 (13): re-checking a library track — its own file is one of the compared versions

def _library_check(app, tmp_path):
    from hearth.ingest.pipeline import queue_censor_check

    ing = Ingest(app, sources=[])
    canon = Canon(title="Song", artists=["Artist"], duration_ms=3000, source="deezer")
    tid = ing.import_file(make_mp3(tmp_path / "a.mp3", "Song", "Artist", freq=440), canon, 0.9)
    with app.db.session() as s:
        f0 = s.get(Track, tid).file_hash
    vid = queue_censor_check(app, tid)
    with app.db.session() as s:
        canon = Canon.from_json(s.get(IngestItem, vid).canon_json)
    assert Path(canon.extra["verify_file"]).exists() and canon.extra["verify_of"] == f"library:{tid}"
    return ing, canon, tid, f0, vid


def test_library_file_that_lost_words_is_replaced(app, tmp_path):
    ing, canon, tid, f0, vid = _library_check(app, tmp_path)
    tried = [{"candidate": _cand(f"library:{tid}"), "score": 0.4, "lost_words": [8.0, 21.2]},
             {"candidate": _cand("hitparad:B"), "score": 0.95, "lost_words": [], "unsure_words": []}]
    out = _out(canon, tmp_path, "hitparad:B", 0.95, tried)
    ing._set(vid, staged_path=str(out.staged), score=0.95)  # as run_item leaves it
    it = ing._verified(vid, canon, out, tmp_path / "stage")
    assert it.status == "done" and it.track_id == tid
    with app.db.session() as s:
        assert s.get(Track, tid).file_hash != f0


def test_library_file_with_every_word_is_kept_even_if_another_scores_higher(app, tmp_path):
    ing, canon, tid, f0, vid = _library_check(app, tmp_path)
    tried = [{"candidate": _cand(f"library:{tid}"), "score": 0.8, "lost_words": []},
             {"candidate": _cand("hitparad:B"), "score": 0.95, "lost_words": []}]
    it = ing._verified(vid, canon, _out(canon, tmp_path, "hitparad:B", 0.95, tried), tmp_path / "stage")
    assert it.status == "done" and "на месте" in it.reasons_json[0]
    with app.db.session() as s:
        assert s.get(Track, tid).file_hash == f0


def test_album_track_asked_for_now_goes_first(app):
    """Windows 2026-12-05: a track clicked further down an album waited ~3 min behind the previous click's tracks."""
    from hearth.api.listen import _first
    from hearth.ingest.pipeline import new_item

    search = new_item(app, "s", origin="search")
    old = [new_item(app, f"o{k}", origin="listen", canon=Canon(title=f"o{k}", artists=["a"], extra={"listen_dz": k}))
           for k in (1, 2, 3)]
    now = [new_item(app, f"n{k}", origin="listen", canon=Canon(title=f"n{k}", artists=["a"], extra={"listen_dz": k}))
           for k in (6, 7, 8)]
    with app.db.session() as s:  # the previous click was a while ago
        for i in old:
            s.get(IngestItem, i).created_at -= 5_000
    _first(app, [6, 7, 8], "listen_dz")
    w = IngestWorker(app)
    assert w._next() == now[0]
    w.ingest._set(now[0], status="done")
    assert w._next() == now[1]
    with app.db.session() as s:  # an abandoned album: no longer first
        for i in (*now, *old):
            s.get(IngestItem, i).created_at -= 10 * 60_000
        s.get(IngestItem, search).created_at -= 20 * 60_000  # asked before them: plain order again
    assert w._next() == search


def test_listen_lane_does_not_wait_for_an_album_download(app):
    """Owner 2026-12-05: an album downloads, then a not-downloaded track is turned on — it has its own lane."""
    from hearth.ingest.pipeline import new_item

    album = [new_item(app, f"a{k}", origin="search", asked_at=1000) for k in range(3)]
    w = IngestWorker(app)
    assert w._take("main") == album[0]  # being fetched now
    heard = new_item(app, "h", origin="listen", canon=Canon(title="h", artists=["x"], extra={"listen_dz": 9}))
    assert w._take("listen") == heard  # at once, beside the album track
    assert w._take("listen") is None
    assert w._take("main") is None  # one request at a time
    w.active.pop(album[0])
    assert w._take("main") == album[1]
    later = new_item(app, "h2", origin="listen", canon=Canon(title="h2", artists=["x"], extra={"listen_dz": 10}))
    w.active.pop(album[1])
    assert w._take("main") == album[2]  # the main lane leaves the heard track alone
    assert w._take("main") is None
    assert w._take("listen") == later


def test_files_checked_under_older_rules_are_checked_again(app, tmp_path):
    """Owner 2026-12-05: «Arguments & Facts» stayed censored — its files were compared before the word lists knew
    «drugs / курим / зенов», and the library re-check skipped anything checked once."""
    from hearth.ingest.pipeline import CHECK_V, needs_censor_check

    ing, _, tid, _, vid = _setup(app, tmp_path)
    with app.db.session() as s:
        assert not needs_censor_check(s, tid)  # a check is waiting
    ing._set(vid, status="done", candidate_json={"check_v": CHECK_V - 1})
    with app.db.session() as s:
        assert needs_censor_check(s, tid)  # older rules
    ing._set(vid, candidate_json={"check_v": CHECK_V})
    with app.db.session() as s:
        assert not needs_censor_check(s, tid)


def test_listen_lane_takes_a_recheck_of_a_heard_track_when_free(app, tmp_path):
    from hearth.ingest.pipeline import new_item, queue_censor_check

    ing, _, tid, _, vid = _setup(app, tmp_path)
    ing._set(vid, status="done")
    album = new_item(app, "a", origin="search")
    w = IngestWorker(app)
    assert w._take("listen") is None  # a plain verify is the main lane's, last
    rid = queue_censor_check(app, tid, listen=True)
    heard = new_item(app, "h", origin="listen", canon=Canon(title="h", artists=["x"], extra={"listen_dz": 9}))
    assert w._take("listen") == heard  # what the player waits for first
    assert w._take("listen") == rid
    assert w._take("main") == album


def test_an_item_without_a_rules_version_does_not_break_the_check(app, tmp_path):
    """Windows 2026-12-05: candidate_json {"check_v": null} (no cross-check) → TypeError → /listen/prepare 500."""
    from hearth.ingest.pipeline import needs_censor_check

    ing, _, tid, _, vid = _setup(app, tmp_path)
    ing._set(vid, status="done", candidate_json={"check_v": None})
    with app.db.session() as s:
        assert needs_censor_check(s, tid)


# ---- 2026-12-08: «Проверить на цензуру» on one track says what came out

def test_a_check_the_user_asked_for_goes_before_background_work(app, tmp_path):
    from hearth.ingest.pipeline import new_item, queue_censor_check

    _, _, tid, _, vid = _setup(app, tmp_path)
    flow = new_item(app, "x", origin="flow")
    asked = queue_censor_check(app, tid, asked=True)
    w = IngestWorker(app)
    assert w._next() == asked
    w.ingest._set(asked, status="done")
    assert w._next() == flow
    w.ingest._set(flow, status="done")
    assert w._next() == vid


def test_what_a_check_says(app, tmp_path):
    from hearth.ingest.pipeline import check_result

    ing, _, tid, _, vid = _library_check(app, tmp_path)
    lib, other = _cand(f"library:{tid}"), {"candidate": _cand("hitparad:B"), "score": 0.9, "same_recording": True}

    def says(status, tried=(), **f):
        return check_result(ing._set(vid, status=status, candidate_json={"tried": list(tried)}, **f))

    assert says("queued")["result"] == "waiting"
    assert says("searching")["result"] == "checking"
    assert says("done", [{"candidate": lib, "score": 0.9}])["result"] == "unknown"  # nothing was compared: not «clean»
    assert says("done", [{"candidate": lib, "lost_words": [], "same_recording": False}, other])["result"] == "unknown"
    r = says("done", [{"candidate": lib, "lost_words": [], "same_recording": True}, other])
    assert (r["result"], r["compared"]) == ("clean", 1)
    assert says("done", [{"candidate": lib, "lost_words": [], "unsure_words": [9.0], "same_recording": True}])["result"] == "unsure"
    r = says("not_found", [{"candidate": lib, "lost_words": [8.0, 21.2], "same_recording": True}, other])
    assert (r["result"], r["lost"], r["at_ms"]) == ("lost", 2, 8000)
    assert says("rejected")["result"] == "settled"
    assert says("failed")["result"] == "failed"
    assert says("done", [{"candidate": lib, "lost_words": [8.0]}, other], track_id=tid)["result"] == "replaced"


def test_a_song_without_such_words_is_only_told_about(app, tmp_path):
    ing, canon, tid, f0, vid = _library_check(app, tmp_path)
    canon.extra["only_tell"] = True
    tried = [{"candidate": _cand(f"library:{tid}"), "score": 0.4, "lost_words": [8.0]},
             {"candidate": _cand("hitparad:B"), "score": 0.95, "lost_words": []}]
    ing._verified(vid, canon, _out(canon, tmp_path, "hitparad:B", 0.95, tried), tmp_path / "stage")
    with app.db.session() as s:
        assert s.get(Track, tid).file_hash == f0


def test_check_over_the_api(app, tmp_path):
    from fastapi.testclient import TestClient

    from hearth.api.app import create_app

    _, _, tid, _, _ = _setup(app, tmp_path)
    c = TestClient(create_app(app, start_workers=False))
    iid = c.post(f"/tracks/{tid}/censor-check").json()["id"]
    assert c.post(f"/tracks/{tid}/censor-check").json()["id"] == iid  # pressed twice
    r = c.get(f"/censor-checks/{iid}").json()
    assert r["result"] == "waiting" and r["track"]["id"] == tid
