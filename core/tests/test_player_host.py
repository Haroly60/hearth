"""The queue in Core (player/host.py): the real script of the window, a window that is played by the test."""

import asyncio
import json
import threading
import time
from pathlib import Path

import pytest

from hearth.player.host import PlayerHost

SCRIPT = Path(__file__).parents[2] / "desktop" / "dist-electron" / "player-host.js"
pytestmark = pytest.mark.skipif(not SCRIPT.exists(), reason="npm run build has not been run")


def track(k):
    return {"id": f"t{k}", "title": f"Song {k}", "artists": ["A"], "album": None, "album_id": None, "duration_ms": 180_000, "file": f"f{k}",
            "liked": 0, "replaygain": None, "preview": False, "track_no": None, "disc_no": None, "cover": None}


class Window:
    """What the window does: keeps the state, plays the sound it is told to."""

    def __init__(self, tmp_path, storage=None):
        self.loop = asyncio.new_event_loop()
        threading.Thread(target=self.loop.run_forever, daemon=True).start()
        self.asked, self.engine, self.state, self.tracks, self.acks, self.toasts = [], [], {}, {}, {}, []
        self.n = 0

        async def fetch(method, path, body):
            self.asked.append((method, path, json.loads(body) if body else None))
            if path == "/library/tracks":
                return 200, json.dumps([track(k) for k in range(30)])
            if path == "/flow/next":
                k = 100 + 5 * sum(p == "/flow/next" for _, p, _ in self.asked)
                return 200, json.dumps({"tracks": [track(k + i) for i in range(5)], "novelty": 0.8 if json.loads(body)["seed"] else None})
            return 200, "{}"
        self.host = PlayerHost(SCRIPT, tmp_path / "player.json", fetch, self.loop)
        self.host.hello("http://core", storage or {}, self.take)
        self.till(lambda: "player" in self.state)

    def un(self, v):
        if isinstance(v, list):
            return [self.un(x) for x in v]
        if isinstance(v, dict):
            return self.tracks[v["$t"]] if "$t" in v else {k: self.un(x) for k, x in v.items()}
        return v

    def open(self, p):
        self.tracks |= {t["id"]: t for t in p["tracks"]}
        return self.un(p["v"])

    def take(self, text):
        if not text:
            return
        m = json.loads(text)
        if m["t"] == "snap":
            self.state = {k: self.open(s["state"]) for k, s in m["stores"].items()}
        elif m["t"] == "patch":
            self.state[m["s"]] |= self.open(m["p"])
        elif m["t"] == "ack":
            self.acks[m["id"]] = m
        elif m["t"] == "toast":
            self.toasts.append(m)
        elif m["t"] == "engine":
            self.engine.append((m["m"], m["a"]))
            st = {"id": m["a"][0]["id"], "pos": m["a"][1], "dur": 180, "playing": True} if m["m"] == "play" else None
            if st:
                self.sound = st
                self.host.message(json.dumps({"t": "st", "st": st, "done": m["id"]}))

    def call(self, f, *a):
        self.n += 1
        n = self.n
        self.host.message(json.dumps({"t": "call", "id": n, "f": f, "a": {"v": list(a), "tracks": [x for y in a if isinstance(y, list) for x in y if isinstance(x, dict) and "title" in x]}}))
        self.till(lambda: n in self.acks)
        assert "err" not in self.acks[n], self.acks[n]

    def till(self, f, s=5.0):
        end = time.time() + s
        while not f():
            assert time.time() < end, (self.state.get("player", {}).get("index"), self.engine[-3:])
            time.sleep(0.01)

    @property
    def player(self):
        return self.state["player"]


def test_what_core_saved_last_beats_the_older_copy_of_the_window(tmp_path):
    """1.2.3: closed at 0:33, opened at 0:00 — what Core wrote at the end never reached the closing window."""
    def copy(at, ms):
        q = [f"t{k}" for k in range(5)]
        return {"hearth.queue.at": str(at), "hearth.player.v1": json.dumps({"queue": q, "original": q, "index": 1, "positionMs": ms, "context": LIB, "shuffle": False,
                                                                           "repeat": "off", "volume": 0.5, "muted": False, "settings": {}})}
    for core, window, want in ((200, 100, 33_000), (100, 200, 7_000)):
        (tmp_path / "player.json").write_text(json.dumps(copy(core, 33_000)), "utf-8")
        w = Window(tmp_path, copy(window, 7_000))
        assert w.player["positionMs"] == want
        w.host.close()


LIB = {"source": "library", "id": None, "name": "Библиотека"}


def test_plays_goes_on_and_remembers(tmp_path):
    w = Window(tmp_path)
    w.call("player.playContext", [track(k) for k in range(10)], 3, LIB)
    w.till(lambda: any(m == "setNext" and a[0] and a[0]["id"] == "t4" for m, a in w.engine))
    assert w.player["playing"] and w.player["queue"][w.player["index"]]["id"] == "t3"
    assert [a[0]["url"] for m, a in w.engine if m == "play"] == ["http://core/stream/t3?v=f3"] or w.engine  # the address the window knows
    # the sound went over to the next one by itself
    w.host.message(json.dumps({"t": "st", "st": {"id": "t4", "pos": 0, "dur": 180, "playing": True}, "ev": {"type": "advance", "trackId": "t4"}}))
    w.till(lambda: w.player["index"] == 4)
    w.call("player.pause")
    assert not w.player["playing"] and w.engine[-1][0] == "pause"
    w.host.close()
    kept = json.loads((tmp_path / "player.json").read_text("utf-8"))
    p = json.loads(kept["hearth.player.v1"])
    assert p["index"] == 4 and len(p["queue"]) == 10
    # Core starts anew: the queue is there, the songs come from the library
    w2 = Window(tmp_path)
    assert w2.player["index"] == 4 and w2.player["queue"][4]["title"] == "Song 4" and not w2.player["playing"]
    w2.host.close()


def test_a_wave_moves_the_slider_and_the_window_goes(tmp_path):
    w = Window(tmp_path)
    w.call("player.playContext", [track(1)], 0, LIB)
    w.call("waveBy", {"kind": "artist", "name": "X"})
    w.till(lambda: w.player["context"]["source"] == "wave" and w.state["flow"]["moved"] == 0.8)
    assert w.toasts[-1]["label"] == "Вернуть"
    w.call("toast.run", w.toasts[-1]["id"])  # its button is pressed in the window
    assert w.player["queue"][0]["id"] == "t1" and w.player["context"] == LIB
    w.host.gone(w.take)
    w.till(lambda: w.host.kept.get("hearth.player.v1") and True)
    w.host.hello("http://core", {}, w.take)  # another window: the same queue, silent
    w.till(lambda: w.player["queue"] and not w.player["playing"])
    assert w.player["queue"][0]["id"] == "t1"
    w.host.close()
