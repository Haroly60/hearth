"""The sound program under the queue's orders (player/sound.py), with a device that only keeps the time."""

import subprocess
import time
from pathlib import Path

import pytest

from hearth.player.sound import Sound

EXE = Path(__file__).parents[2] / "audio" / "hearth-audio"
pytestmark = pytest.mark.skipif(not EXE.exists(), reason="make -C audio has not been run")


def test_plays_joins_and_says_what_is_missing(tmp_path, monkeypatch):
    monkeypatch.setenv("HEARTH_SILENT", "1")
    for n, f in (("a", 330), ("b", 440)):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=frequency={f}:duration=3", str(tmp_path / f"{n} «ё».flac")], check=True)

    def find(tid):
        p = tmp_path / f"{tid} «ё».flac"
        if not p.exists():
            raise FileNotFoundError(tid)
        return str(p), 3.0
    news = []
    s = Sound(str(EXE), find, news.append, lambda v: None)

    def till(f, sec=6.0):
        end = time.time() + sec
        while not f():
            assert time.time() < end, news[-4:]
            time.sleep(0.02)
    try:
        t = lambda i: {"id": i, "url": "", "replaygain": None}  # noqa: E731
        s.order({"m": "play", "a": [t("a"), 0, True], "id": 1})
        till(lambda: any(m.get("done") == 1 for m in news) and s.st["playing"])
        assert s.st["id"] == "a" and s.st["dur"] == pytest.approx(3, abs=0.01)
        s.order({"m": "setNext", "a": [t("b"), True], "id": 2})
        till(lambda: any((m.get("ev") or {}).get("type") == "advance" for m in news))
        assert s.st["id"] == "b"
        s.order({"m": "pause", "a": [], "id": 3})
        till(lambda: not s.st["playing"])
        s.order({"m": "resume", "a": [], "id": 4})
        till(lambda: any((m.get("ev") or {}).get("type") == "ended" for m in news))
        s.order({"m": "play", "a": [t("none"), 0, True], "id": 5})
        till(lambda: any((m.get("ev") or {}).get("error") == "HTTP 404" for m in news) and any(m.get("done") == 5 for m in news))
    finally:
        s.close()
    assert s.proc.poll() is not None


@pytest.mark.skipif(not hasattr(__import__("signal"), "SIGSTOP"), reason="no SIGSTOP")
def test_a_sound_that_falls_silent_is_started_again(tmp_path, monkeypatch):
    """2026-12-24, Windows: no sound, and the song «played» to its end by the clock."""
    import os
    import signal

    monkeypatch.setenv("HEARTH_SILENT", "1")
    monkeypatch.setattr(Sound, "EACH_S", 0.3)
    f = tmp_path / "a.flac"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=30", str(f)], check=True)
    news = []
    s = Sound(str(EXE), lambda tid: (str(f), 30.0), news.append, lambda v: None)
    try:
        s.order({"m": "play", "a": [{"id": "a", "url": "", "replaygain": None}, 5, True], "id": 1})
        end = time.time() + 5
        while not s.st["playing"] and time.time() < end:
            time.sleep(0.02)
        was = s.proc
        os.kill(was.pid, signal.SIGSTOP)
        end = time.time() + 8
        while (s.proc is was or not s.st["playing"]) and time.time() < end:
            time.sleep(0.05)
        assert s.proc is not was and s.st["id"] == "a" and s.st["playing"] and 4.5 < s.st["pos"] < 9
        assert not any((m.get("ev") or {}).get("type") == "error" for m in news)  # the queue does not go on to another song
    finally:
        s.close()


def test_song_after_song_with_crossfades(tmp_path, monkeypatch):
    """2026-12-25: what comes next is told at the start of a crossfade, and was thrown away as long as it lasted: after the second song
    the queue was «over», and a wave began in the middle of an artist."""
    monkeypatch.setenv("HEARTH_SILENT", "1")
    for n in "abcd":
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=3", str(tmp_path / f"{n}.flac")], check=True)
    heard, order = [], iter("cd")

    def news(m):
        ev = m.get("ev") or {}
        if ev.get("type") in ("advance", "ended", "error", "nextError"):
            heard.append(ev.get("trackId") or ev["type"])
        if ev.get("type") == "advance":  # as the queue does
            n = next(order, None)
            s.order({"m": "setNext", "a": [{"id": n, "url": "", "replaygain": None} if n else None, False], "id": 9})
    s = Sound(str(EXE), lambda tid: (str(tmp_path / f"{tid}.flac"), 3.0), news, lambda v: None)
    try:
        s.order({"m": "set", "a": [{"crossfadeSec": 1}], "id": 1})
        s.order({"m": "play", "a": [{"id": "a", "url": "", "replaygain": None}, 0, True], "id": 2})
        s.order({"m": "setNext", "a": [{"id": "b", "url": "", "replaygain": None}, False], "id": 3})
        end = time.time() + 14
        while "ended" not in heard and time.time() < end:
            time.sleep(0.05)
        assert heard == ["b", "c", "d", "ended"]
    finally:
        s.close()


def test_it_runs_from_a_copy(tmp_path):
    from hearth.player.sound import aside

    exe, home = tmp_path / "hearth-audio.exe", tmp_path / "bin"
    exe.write_bytes(b"one")
    a = Path(aside(str(exe), home))
    assert a.read_bytes() == b"one" and aside(str(exe), home) == str(a)
    exe.write_bytes(b"two")  # an update
    b = Path(aside(str(exe), home))
    assert b.read_bytes() == b"two" and list(home.iterdir()) == [b]
    (tmp_path / "file").write_text("")
    assert aside(str(exe), tmp_path / "file") == str(exe)  # nowhere to put it: as before


def test_the_device_stays_open_after_a_pause(monkeypatch):
    """For Bluetooth headphones (owner 2026-12-25): with the setting it closes a while later, without it at once."""
    env = {**__import__("os").environ, "HEARTH_SILENT": "1"}
    p = subprocess.Popen([EXE], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, text=True, bufsize=1)

    def do(*a):
        p.stdin.write("\t".join(map(str, a)) + "\n")
        p.stdin.flush()

    def is_open():
        do("device")
        while not (line := p.stdout.readline()).startswith("open"):
            pass
        return line.split()[1] == "1"
    f = f"{__import__('tempfile').mkdtemp()}/a.flac"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=20", f], check=True)
    try:
        do("play", "a", f, 0, 0, 1, 1)
        time.sleep(0.5)
        assert is_open()
        do("pause")
        assert not is_open()
        do("keep", 1)
        do("resume")
        do("pause")
        assert is_open()
        time.sleep(0.5)
        do("resume")  # the short pause it is for
        do("pause")
        time.sleep(0.6)
        assert is_open()  # counted from the last pause
        time.sleep(0.8)
        assert not is_open()
    finally:
        p.kill()
