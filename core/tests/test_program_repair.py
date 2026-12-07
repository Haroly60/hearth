"""Owner 2026-12-07: a friend touched something in git while installing — the program checks and restores its files."""
import subprocess

import pytest
from fastapi.testclient import TestClient

from hearth.api import update
from hearth.api.app import create_app


def git(cwd, *a):
    return subprocess.run(["git", "-C", str(cwd), "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True,
                          capture_output=True, text=True).stdout.strip()


@pytest.fixture
def clone(tmp_path, monkeypatch):
    src = tmp_path / "src"
    src.mkdir()
    git(src, "init", "-q", "-b", "master")
    for n in ("a.txt", "b.txt"):
        (src / n).write_text(f"{n}\n")
    git(src, "add", ".")
    git(src, "commit", "-qm", "one")
    dst = tmp_path / "dst"
    git(tmp_path, "clone", "-q", str(src), str(dst))
    (dst / "desktop" / "dist").mkdir(parents=True)
    (dst / "desktop" / "dist" / ".built").write_text("x")
    monkeypatch.setattr(update, "REPO", dst)
    return src, dst


def test_clean_clone_has_no_problems(app, clone):
    with TestClient(create_app(app, start_workers=False)) as c:
        assert c.get("/update/verify").json()["problems"] == []


def test_repair_restores_and_keeps_a_copy(app, clone):
    src, dst = clone
    (dst / "a.txt").write_text("broken\n")
    (dst / "b.txt").unlink()
    (dst / "mine.txt").write_text("not the program's\n")
    (src / "a.txt").write_text("a.txt v2\n")
    git(src, "commit", "-qam", "two")
    with TestClient(create_app(app, start_workers=False)) as c:
        assert len(c.get("/update/verify").json()["problems"]) == 2
        r = c.post("/update/repair").json()
    assert r["left"] == [] and "broken" in open(r["backup"], encoding="utf-8").read()
    assert (dst / "a.txt").read_text() == "a.txt v2\n" and (dst / "b.txt").exists() and (dst / "mine.txt").exists()
    assert not (dst / "desktop" / "dist" / ".built").exists()  # the interface is built anew


def test_own_commits_and_detached_head(app, clone):
    _, dst = clone
    (dst / "a.txt").write_text("own\n")
    git(dst, "commit", "-qam", "own")
    own = git(dst, "rev-parse", "HEAD")
    git(dst, "checkout", "-q", "--detach")
    with TestClient(create_app(app, start_workers=False)) as c:
        assert len(c.get("/update/verify").json()["problems"]) == 2
        assert c.post("/update/repair").json()["left"] == []
    assert own in git(dst, "branch", "--list", "backup-*", "--format=%(objectname)")
    assert git(dst, "symbolic-ref", "--short", "HEAD") == "master" and (dst / "a.txt").read_text() == "a.txt\n"
