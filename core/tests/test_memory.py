from hearth import memory
from hearth.ingest import audiocheck, wordcheck


def test_tidy_drops_the_comparison_caches():
    wordcheck._CACHE[("a",)] = object()
    audiocheck._ENV_CACHE[("a",)] = [0.0]
    memory.tidy()
    assert not wordcheck._CACHE and not audiocheck._ENV_CACHE


def test_the_lane_tidies_once_after_its_work(app, monkeypatch):
    from hearth.ingest import worker

    class Stop(Exception):
        pass

    w = worker.IngestWorker(app)
    calls, clock, items = [], [1_000_000], ["x", None, None, None]
    monkeypatch.setattr(worker, "tidy", lambda: calls.append(clock[0]))
    monkeypatch.setattr(worker, "now_ms", lambda: clock[0])

    def take(lane):
        if not items:
            raise Stop
        return items.pop(0)

    class Wake:
        def wait(self, s):
            clock[0] += int(s * 1000)

        def clear(self):
            pass

    monkeypatch.setattr(w, "_take", take)
    monkeypatch.setattr(w, "_run", lambda *a: None)
    w.wakes["main"] = Wake()
    try:
        w._loop("main")
    except Stop:
        pass
    assert calls == [1_030_000]  # not right after the item, and one time
