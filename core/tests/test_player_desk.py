import time

from hearth.player import desk
from hearth.player.host import _at


def test_core_leaves_after_silence_without_a_window(monkeypatch):
    monkeypatch.setattr(desk.Quiet, "AFTER_S", 0.15)
    st = {"window": True, "playing": False}
    left = []
    desk.Quiet(lambda: st["window"], lambda: st["playing"], lambda: left.append(1), step=0.02)
    time.sleep(0.3)
    assert not left  # a window, though silent
    st.update(window=False, playing=True)
    time.sleep(0.3)
    assert not left  # it plays on without one
    st["playing"] = False
    for _ in range(100):  # a busy machine is late (GitHub 2026-12-25)
        if left:
            break
        time.sleep(0.05)
    assert left == [1]


def test_which_copy_of_the_queue_is_newer():
    assert _at({"hearth.queue.at": "20"}) > _at({"hearth.queue.at": "7"}) > _at({}) == _at({"hearth.queue.at": "x"})


def test_the_menu_says_what_plays():
    said = []
    d = desk.Desk(said.append, lambda: said.append("leave"))
    d.update({"title": "Ламбо", "artists": ["Платина"], "playing": True, "positionMs": 1000})
    assert [t for _, t in d.menu()][0] == "Ламбо — Платина" and "Пауза" in dict((t, n) for n, t in d.menu())
    d.pressed(3), d.pressed(4), d.pressed(5)
    assert said == [{"type": "toggle"}, {"type": "next"}, "leave"] and d.position_ms() >= 1000
