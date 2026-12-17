"""A copy of the database before another version of the app first opens it (owner 2026-12-18: «чтоб точно ни у
кого ничего не потерялось» on the move to the installed app). The schema is migrated on start, so the copy is the
way back. <data>/backups/hearth-<when>-before-<version>.db (+ config.json); the last KEEP are kept."""

from __future__ import annotations

import logging
import os
import shutil
import sqlite3
import time
from pathlib import Path

from .textio import read_json, write_json

log = logging.getLogger("hearth.backup")
KEEP = 3


def before_version(data_dir: Path, version: str | None) -> Path | None:
    """Called before the DB is opened. Copies it once per new app version; None when nothing was done."""
    version = version or os.environ.get("HEARTH_APP_VERSION")
    db = data_dir / "hearth.db"
    if not version or not db.exists():
        return None
    mark = data_dir / "backups" / "last_version.json"
    try:
        last = (read_json(mark) or {}).get("version") if mark.exists() else None
    except (OSError, ValueError):
        last = None
    if last == version:
        return None
    out_dir = data_dir / "backups"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out = out_dir / f"hearth-{stamp}-before-{version}.db"
    src = sqlite3.connect(f"file:{db}?mode=ro", uri=True)  # the WAL is read too: a consistent copy
    try:
        dst = sqlite3.connect(out)
        with dst:
            src.backup(dst)
        dst.close()
    finally:
        src.close()
    if (data_dir / "config.json").exists():
        shutil.copy2(data_dir / "config.json", out.with_suffix(".config.json"))
    write_json(mark, {"version": version, "backup": out.name})
    for old in sorted(out_dir.glob("hearth-*-before-*.db"))[:-KEEP]:
        old.unlink(missing_ok=True)
        old.with_suffix(".config.json").unlink(missing_ok=True)
    log.info("database copied to %s before version %s", out, version)
    return out
