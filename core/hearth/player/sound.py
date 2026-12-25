"""The sound outside the window (round 141): audio/hearth-audio, a small program of its own, told what to play by the queue in Core
(player/host.py). It stands where the window's Web Audio engine stood: the same orders (`engine` messages of desktop/src/brain), the
same news back (`st`)."""

from __future__ import annotations

import contextlib
import hashlib
import logging
import os
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path

from ..library.probe import tool

log = logging.getLogger("hearth.sound")
FIND = Callable[[str], tuple[str, float]]  # track id -> file, seconds as heard; raises FileNotFoundError


def program() -> str | None:
    """HEARTH_AUDIO, else next to ffmpeg in the installed app. None: the window makes the sound."""
    if (p := os.environ.get("HEARTH_AUDIO")) is not None:
        return p if Path(p).is_file() else None
    return tool("hearth-audio") if os.environ.get("HEARTH_BIN") else None


def aside(exe: str, home: Path) -> str:
    """Windows does not let a running program's file be replaced: started from the git folder, it blocked the update half-way
    (2026-12-25). So a copy in the data folder runs, named by what is in it."""
    data = Path(exe).read_bytes()
    to = home / f"hearth-audio-{hashlib.sha256(data).hexdigest()[:12]}{Path(exe).suffix}"
    try:
        home.mkdir(parents=True, exist_ok=True)
        if not to.is_file() or to.stat().st_size != len(data):
            to.write_bytes(data)
            to.chmod(0o755)
        for old in home.glob("hearth-audio-*"):
            if old != to:
                with contextlib.suppress(OSError):  # still running: the next time
                    old.unlink()
    except OSError as e:
        log.warning("the sound program runs from its own place: %r", e)
        return exe
    return str(to)


class Sound:
    EACH_S = 5.0

    def __init__(self, exe: str, find: FIND, news: Callable[[dict], None], picture: Callable[[str], None]) -> None:
        self.exe, self.find, self.news, self.picture = exe, find, news, picture
        self.dur: dict[str, float] = {}
        self.st = {"id": None, "pos": 0.0, "dur": 0.0, "playing": False}
        self.kept: dict[str, list] = {}  # volume, EQ…: told again after a restart
        self.normalize = True
        self.waits: dict[str, list[int]] = {}  # track -> orders «play» that wait for it to sound
        self.asked = 0
        self.lat = 0.0
        self.lock = threading.Lock()
        self.tracks: dict[str, dict] = {}  # the ones ordered lately
        self.next: list | None = None
        self.answered = time.monotonic()
        self.dead = False
        self.proc: subprocess.Popen | None = None
        self._start()
        threading.Thread(target=self._clock, name="sound-clock", daemon=True).start()

    def _start(self) -> None:
        env = {**os.environ, "HEARTH_FFMPEG": tool("ffmpeg") or "ffmpeg", "HEARTH_FFPROBE": tool("ffprobe") or "ffprobe"}
        self.proc = subprocess.Popen([self.exe], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env,
                                     creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        threading.Thread(target=self._read, args=(self.proc,), name="sound", daemon=True).start()
        for m, a in self.kept.items():
            self._order(m, a)

    def say(self, *a: object) -> None:
        line = "\t".join(str(x) for x in a) + "\n"
        try:
            with self.lock:
                self.proc.stdin.write(line.encode("utf-8"))
                self.proc.stdin.flush()
        except (OSError, ValueError):
            pass  # it has died: _read starts another

    # ---- orders of the queue

    def order(self, m: dict) -> None:
        name, a, n = m["m"], m["a"], m["id"]
        if name in ("setVolume", "setEq"):
            self.kept[name] = a
        elif name == "set":
            for k, v in a[0].items():
                self.kept[f"set.{k}"] = [{k: v}]
        if name == "play":
            return self._play(n, *a)
        self._order(name, a)
        self.tell(done=n)

    def _gain(self, t: dict) -> float:
        return float(t.get("replaygain") or 0) if self.normalize else 0.0

    def _file(self, t: dict) -> str:
        path, self.dur[t["id"]] = self.find(t["id"])
        self.tracks[t["id"]] = t
        for d in (self.dur, self.tracks):
            while len(d) > 8:
                d.pop(next(iter(d)))
        return path

    def _play(self, n: int, t: dict, offset: float, autoplay: bool) -> None:
        try:
            path = self._file(t)
        except FileNotFoundError:
            self.say("stop")
            self.st = {"id": None, "pos": 0.0, "dur": 0.0, "playing": False}
            self.tell(ev={"type": "error", "trackId": t["id"], "error": "HTTP 404"})  # the words the window uses: the file is looked for again
            return self.tell(done=n)
        for other in list(self.waits):  # another one was chosen meanwhile
            for w in self.waits.pop(other):
                self.tell(done=w)
        self.waits[t["id"]] = [n]
        self.next = None
        self.say("play", t["id"], path, offset or 0, self._gain(t), t.get("rate") or 1, int(autoplay is not False))

    def _order(self, name: str, a: list) -> None:
        if name.startswith("set."):
            name = "set"
        if name == "setNext":
            t, gapless = a
            self.next = a if t else None
            if t is None:
                return self.say("nonext")
            try:
                self.say("next", t["id"], self._file(t), self._gain(t), t.get("rate") or 1, int(bool(gapless)))
            except FileNotFoundError:
                self.tell(ev={"type": "nextError", "trackId": t["id"], "error": "HTTP 404"})
        elif name == "set":
            if "crossfadeSec" in a[0]:
                self.say("crossfade", a[0]["crossfadeSec"])
            if "normalize" in a[0]:
                self.normalize = bool(a[0]["normalize"])
        elif name == "setVolume":
            self.say("volume", a[0])
        elif name == "keep":
            self.say("keep", a[0])
        elif name == "setEq":
            gains, on = a
            self.say("eq", *(gains if on else [0] * 10))
        elif name == "seek":
            self.say("seek", a[0])
        elif name in ("pause", "resume", "stop"):
            self.say(name)
            if name == "stop":
                self.st = {"id": None, "pos": 0.0, "dur": 0.0, "playing": False}
        self.say("status")

    def real(self) -> dict:
        """What the program itself has said last, not what the queue counts."""
        return {**self.st, "ago": round(time.monotonic() - self.answered, 1), "alive": self.proc.poll() is None}

    def keep(self, on: bool) -> None:
        """A minute of open device after a pause (cfg.keep_sound)."""
        self.kept["keep"] = [60 if on else 0]
        self.say("keep", *self.kept["keep"])

    def viz(self, on: bool) -> None:
        self.say("viz", 40 if on else 0)

    # ---- news of the sound

    def tell(self, ev: dict | None = None, done: int | None = None) -> None:
        m: dict = {"t": "st", "st": self.st}
        if ev:
            m["ev"] = ev
        if done is not None:
            m["done"] = done
        self.news(m)

    def _read(self, proc: subprocess.Popen) -> None:
        for raw in proc.stdout:
            f = raw.decode("utf-8", "replace").rstrip("\r\n").split("\t")
            try:
                self._heard(f)
            except Exception:
                log.exception("sound: %s", f[:3])
        if self.dead or proc is not self.proc:
            return
        was, nxt = self.st, self.next
        log.error("the sound program has ended (%s) at %.1f s of %s, starting it again", proc.wait(), was["pos"], was["id"])
        self.st = {**was, "playing": False}
        self.tell()
        time.sleep(1)
        self._start()
        t = self.tracks.get(was["id"])
        if t:  # where it broke off; nobody has to press anything
            self.say("play", t["id"], self._file(t), was["pos"], self._gain(t), t.get("rate") or 1, int(was["playing"]))
            if nxt:
                self._order("setNext", nxt)
                self.next = nxt
        for waits in self.waits.values():
            for n in waits:
                self.tell(done=n)
        self.waits.clear()

    def _heard(self, f: list[str]) -> None:
        what, tid = f[0], f[1] if len(f) > 1 else ""
        if what == "viz":
            self.picture(tid)
        elif what == "device":
            self.lat = float(f[2]) if len(f) > 2 else 0.0
            log.info("sound: %s, %.0f ms ahead", tid, self.lat * 1000)
        elif what == "pos":
            self.answered = time.monotonic()
            dur = float(f[3]) or self.dur.get(tid, 0.0)
            self.st = {"id": tid or None, "pos": float(f[2]), "dur": dur, "playing": f[4] == "1"}
            self.tell()
        elif what == "playing":
            self.say("status")
            self.tell(ev={"type": "loading", "trackId": None})
            for n in self.waits.pop(tid, []):
                self.st = {**self.st, "id": tid, "dur": self.dur.get(tid, 0.0)}
                self.tell(done=n)
        elif what == "loading":
            self.tell(ev={"type": "loading", "trackId": tid})
        elif what == "advance":
            self.st = {"id": tid, "pos": 0.0, "dur": self.dur.get(tid, 0.0), "playing": True}
            self.tell(ev={"type": "advance", "trackId": tid})
            self.say("status")
        elif what == "ended":
            self.st = {"id": None, "pos": 0.0, "dur": 0.0, "playing": False}
            self.tell(ev={"type": "ended"})
        elif what in ("error", "nexterror"):
            if what == "error":
                self.st = {"id": None, "pos": 0.0, "dur": 0.0, "playing": False}
            self.tell(ev={"type": "error" if what == "error" else "nextError", "trackId": tid, "error": "the file cannot be decoded"})
            for n in self.waits.pop(tid, []):
                self.tell(done=n)

    def _clock(self) -> None:
        """The queue counts the seconds by itself between the news; once in a while the two agree."""
        while not self.dead:
            time.sleep(self.EACH_S)
            if not self.st["playing"]:
                self.answered = time.monotonic()
                continue
            if time.monotonic() - self.answered > 2.4 * self.EACH_S:
                log.error("the sound program is silent for %.0f s", time.monotonic() - self.answered)
                self.answered = time.monotonic()
                self.proc.kill()  # _read starts another, from the same second
                continue
            self.say("status")

    def close(self) -> None:
        self.dead = True
        self.say("quit")
        try:
            self.proc.wait(2)
        except subprocess.TimeoutExpired:
            self.proc.kill()
