"""«Проверить обновления»: the app runs from a git clone, so updating = `git pull` + restart."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from fastapi import APIRouter, HTTPException

router = APIRouter()
REPO = Path(__file__).resolve().parents[3]


def _git(*args: str, timeout: int = 30) -> str:
    git = shutil.which("git")
    if git is None:
        raise HTTPException(501, "git не найден в PATH")
    r = subprocess.run([git, "-C", str(REPO), *args], capture_output=True, text=True, timeout=timeout,
                       encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise HTTPException(502, (r.stderr or r.stdout).strip()[:500] or f"git {args[0]} failed")
    return r.stdout.rstrip()  # not strip(): `status --porcelain` lines start with a space


@router.get("/update/check")
def check():
    if not (REPO / ".git").exists():
        raise HTTPException(501, "программа запущена не из git-клона")
    _git("fetch", "--quiet", "origin", timeout=60)
    behind = int(_git("rev-list", "--count", "HEAD..@{u}") or 0)
    ahead = int(_git("rev-list", "--count", "@{u}..HEAD") or 0)
    log = _git("log", "--format=%h\t%cs\t%s", "HEAD..@{u}").splitlines() if behind else []
    dirty = [ln[3:] for ln in _git("status", "--porcelain", "--untracked-files=no").splitlines()]
    dirty = [p for p in dirty if not _only_eol_or_mode(p)]  # Windows line endings are not a real change
    return {"behind": behind, "ahead": ahead, "dirty": dirty, "current": _git("log", "-1", "--format=%h %cs %s"),
            "changes": [dict(zip(("hash", "date", "subject"), ln.split("\t", 2), strict=False)) for ln in log[:30]]}


def _only_eol_or_mode(path: str) -> bool:
    """True if the "change" is just CRLF/LF or the executable bit (what a Windows checkout does by itself)."""
    git = shutil.which("git")
    r = subprocess.run([git, "-C", str(REPO), "-c", "core.fileMode=false", "diff", "--ignore-cr-at-eol", "--quiet",
                        "--", path], capture_output=True, timeout=30)
    return r.returncode == 0


def heal() -> list[str]:
    """Restore files whose only difference is line endings / mode, so `git pull` is not blocked by them."""
    dirty = [ln[3:] for ln in _git("status", "--porcelain", "--untracked-files=no").splitlines()]
    noise = [p for p in dirty if _only_eol_or_mode(p)]
    if noise:
        _git("checkout", "--", *noise)
    return [p for p in dirty if p not in noise]


@router.post("/update/apply")
def apply():
    real = heal()
    if real:
        raise HTTPException(409, f"в папке программы изменены файлы: {', '.join(real[:5])} — обновление их перезаписало бы")
    before = _git("rev-parse", "HEAD")
    _git("pull", "--ff-only", timeout=120)
    after = _git("rev-parse", "HEAD")
    changed = _git("diff", "--name-only", before, after).splitlines() if before != after else []
    deps = [f for f in changed if f.endswith(("pyproject.toml", "uv.lock", "package.json", "package-lock.json"))]
    return {"updated": before != after, "files": len(changed), "deps_changed": deps, "restart": before != after}
