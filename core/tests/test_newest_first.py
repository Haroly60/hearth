"""Owner 2026-12-06: the last request has priority, the earlier ones wait behind it."""

import threading
import time

import pytest

from hearth.db.models import IngestItem
from hearth.db.ops import now_ms
from hearth.ingest import pipeline as P
from hearth.ingest.canon import Canon
from hearth.ingest.worker import IngestWorker


def until(cond, what=""):
    end = time.time() + 10
    while not cond():
        assert time.time() < end, what
        time.sleep(0.01)


@pytest.fixture
def lane(app, monkeypatch):
    """A worker whose searches are steps let through one by one: `go(query)` finishes that search."""
    log, gates = [], {}

    def gate(q):
        return gates.setdefault(q, threading.Event())

    def run(self, iid):
        with app.db.session() as s:
            q = s.get(IngestItem, iid).query
        self._item = iid
        self._set(iid, status="searching")
        log.append(f"+{q}")
        while not gate(q).is_set():
            self._checkpoint()
            time.sleep(0.01)
        self._checkpoint()
        log.append(f"-{q}")
        return self._set(iid, status="done")

    monkeypatch.setattr(P.Ingest, "run_item", run)
    w = IngestWorker(app)
    w.start()

    def status(iid):
        with app.db.session() as s:
            return s.get(IngestItem, iid).status

    yield w, log, (lambda q: gate(q).set()), status
    for q in list(gates):
        gate(q).set()


def ask(app, w, q, **kw):
    iid = P.new_item(app, q, **kw)
    w.kick()
    return iid


def test_new_request_starts_at_once_and_the_old_one_goes_on_after_it(app, lane):
    w, log, go, status = lane
    old = [ask(app, w, q, asked_at=1000) for q in ("a1", "a2")]
    until(lambda: log == ["+a1"])
    new = [ask(app, w, q, asked_at=2000) for q in ("b1", "b2")]
    until(lambda: log == ["+a1", "+b1"])
    until(lambda: status(old[0]) == "queued")  # shown as waiting, not started twice
    go("a1")
    last = ask(app, w, "c", asked_at=3000)
    until(lambda: log[-1] == "+c")
    until(lambda: status(new[0]) == "queued")
    for q in ("b1", "b2", "a2", "c"):
        go(q)
    until(lambda: all(status(i) == "done" for i in (*old, *new, last)), log)
    assert log == ["+a1", "+b1", "+c", "-c", "-b1", "+b2", "-b2", "-a1", "+a2", "-a2"]
    until(lambda: not w.active)


def test_searches_wait_while_the_player_waits(app, lane):
    w, log, go, status = lane
    old = ask(app, w, "old", asked_at=1000)
    until(lambda: log == ["+old"])
    heard = P.new_item(app, "heard", origin="listen", canon=Canon(title="h", artists=["x"], extra={"listen_dz": 9}))
    w.player_waits(heard, 2000)
    w.kick()
    until(lambda: "+heard" in log)
    until(lambda: status(old) == "queued")
    go("old")
    new = ask(app, w, "new", asked_at=now_ms())  # asked after the album was turned on: not held
    go("new")
    until(lambda: status(new) == "done")
    assert "-old" not in log
    w.player_waits(heard, 2000)
    go("heard")
    until(lambda: status(old) == "done")
    assert log.index("-heard") < log.index("-old")


def test_another_track_turned_on_goes_before_the_one_loading(app, lane):
    w, log, go, status = lane
    a, b = (P.new_item(app, q, origin="listen", canon=Canon(title=q, artists=["x"], extra={"listen_dz": k}), status=st)
            for k, (q, st) in enumerate((("a", "queued"), ("b", "proposed"))))
    w.player_waits(a, 1000)
    w.kick()
    until(lambda: log == ["+a"])
    with app.db.session() as s:
        s.get(IngestItem, b).status = "queued"
    w.player_waits(b, 2000)
    until(lambda: log == ["+a", "+b"])
    until(lambda: status(a) == "queued")
    w.player_waits(a, 3000)  # back to the first one, which lies under «b»: neither may stop for the other
    go("a")
    go("b")
    until(lambda: status(a) == status(b) == "done")


def test_the_player_gone_silent_holds_nothing(app, lane):
    w, log, go, status = lane
    heard = P.new_item(app, "h", origin="listen", status="searching")
    w._player = (heard, now_ms(), now_ms() - 60_000)
    old = ask(app, w, "old", asked_at=1000)
    go("old")
    until(lambda: status(old) == "done")


def test_background_work_is_behind_every_request(app):
    for o in ("flow", "verify", "listen"):
        with app.db.session() as s:
            assert s.get(IngestItem, P.new_item(app, o, origin=o)).asked_at == 0
