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
