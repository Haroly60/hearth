"""A find joins the library while it plays: on Windows the sound program holds its file (owner 2026-12-25, Dmtboy «RANETKI»: said to be
added, and was not). Runs on Windows in CI too."""

import time
from pathlib import Path

from hearth.db.models import File, Track
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest
from hearth.recs import cache, engine

from .conftest import make_mp3


def find(app, tmp_path, name: str, freq: int = 500):
    p = make_mp3(tmp_path / f"x/{name}.mp3", name, "D", "", freq)
    tid = Ingest(app, sources=[]).import_file(p, Canon(title=name, artists=["D"]), 0.9, preview=True)
    with app.db.session() as s:
        return tid, Path(s.get(File, s.get(Track, tid).file_hash).path_rel)


def test_added_while_its_file_is_open(app, tmp_path):
    tid, path = find(app, tmp_path, "RANETKI")
    with path.open("rb") as playing:  # as ffmpeg opens it: on Windows nobody can move or delete it now
        assert engine.react(app, tid, "add") == "added"
        assert playing.read(4)
        assert path.exists()  # a seek opens it again
    with app.db.session() as s:
        t = s.get(Track, tid)
        assert not t.preview and (app.cfg.lib_root / s.get(File, t.file_hash).path_rel).exists()
        assert not s.get(File, t.file_hash).path_rel.startswith(str(app.cfg.flow_cache_dir))


def test_what_was_left_is_swept_later(app, tmp_path):
    tid, path = find(app, tmp_path, "One")
    kept, still = find(app, tmp_path, "Two", 700)
    engine.react(app, tid, "add")
    assert cache.sweep(app) == 0 and path.exists()  # it may be playing
    now = time.time
    try:
        cache.time.time = lambda: now() + cache.SWEEP_S + 5
        assert cache.sweep(app) == 1 and not path.exists() and still.exists()
    finally:
        cache.time.time = now


def test_add_when_the_find_is_gone(app, tmp_path):
    from hearth.db.models import IngestItem

    tid, _ = find(app, tmp_path, "One")
    engine.react(app, tid, "skip")
    cache.evict(app, tid)
    assert engine.react(app, tid, "add") == "searching" and engine.react(app, tid, "skip") == "noop"
    with app.db.session() as s:
        assert [i.origin for i in s.query(IngestItem)] == ["search"]


def test_producers_after_a_dash():
    from hearth.library.dedup import _title_key

    assert _title_key("FUCK YEAH - prod. diklor") == _title_key("FUCK YEAH (prod. diklor)") == _title_key("fuck yeah")
    assert _title_key("Love - prodigy") != _title_key("Love")


def test_the_copy_of_a_failed_try_is_taken(app, tmp_path):
    import shutil

    tid, path = find(app, tmp_path, "One")
    to = app.cfg.lib_root / "D" / "One" / "One.mp3"
    to.parent.mkdir(parents=True)
    shutil.copy(path, to)
    engine.react(app, tid, "add")
    assert [p.name for p in to.parent.parent.rglob("*.mp3")] == ["One.mp3"]
