"""The database is copied before another app version first opens it (the move to the installed app, 2026-12-18)."""

import sqlite3

from hearth import backup


def test_copied_once_per_version_and_old_ones_go(tmp_path):
    db = tmp_path / "hearth.db"
    c = sqlite3.connect(db)
    c.execute("create table t (x)")
    c.execute("insert into t values (42)")
    c.commit()
    (tmp_path / "config.json").write_text("{}")
    first = backup.before_version(tmp_path, "1.0.0")
    assert first and sqlite3.connect(first).execute("select x from t").fetchone() == (42,)
    assert first.with_suffix(".config.json").exists()
    assert backup.before_version(tmp_path, "1.0.0") is None  # the same version: no second copy
    for i in range(6):
        backup.before_version(tmp_path, f"1.0.{i + 1}")
    assert len(list((tmp_path / "backups").glob("hearth-*-before-*.db"))) == backup.KEEP
    assert backup.before_version(tmp_path, None) is None  # no version told: nothing (tests, a plain `hearth serve`)
