"""`hearth sync-diag "название" ...`: why a library track does not reach the other device. Read-only.

Prints, per track with that title: the row (deleted / preview / owner), whether its rows were ever published
(the key's field clock), the last ops on «deleted», a held remote delete, the file and its path — the things
`republish_lost` and the sync look at. Owner 2026-12-10: 8 tracks on the PC never showed on the laptop."""
from __future__ import annotations

import json

from sqlalchemy import select

from ..context import App
from ..db.models import FieldClock, File, OpLog, PendingDelete, Track


def report(app: App, titles: list[str]) -> list[dict]:
    out = []
    with app.db.session() as s:
        for title in titles:
            rows = s.scalars(select(Track).where(Track.title.ilike(f"%{title}%"))).all()
            if not rows:
                out.append({"title": title, "rows": "нет ни одной строки"})
            for t in rows:
                clock = lambda e, i, f: s.get(FieldClock, (e, i, f))  # noqa: E731
                f = s.get(File, t.file_hash) if t.file_hash else None
                ops = s.scalars(select(OpLog).where(OpLog.entity == "tracks", OpLog.entity_id == t.id,
                                                    OpLog.field == "deleted").order_by(OpLog.hlc)).all()
                out.append({
                    "title": t.title, "id": t.id, "mine": t.user_id == app.user_id, "user_id": t.user_id,
                    "deleted": t.deleted, "preview": t.preview, "merged_into": t.merged_into, "added_at": t.added_at,
                    "published": clock("tracks", t.id, "id") is not None,
                    "has_ops": s.scalar(select(OpLog.op_id).where(OpLog.entity_id == t.id).limit(1)) is not None,
                    "deleted_ops": [(o.hlc[:15], o.device_id[-6:], o.value_json) for o in ops],
                    "deleted_clock": (c.hlc[:15] if (c := clock("tracks", t.id, "deleted")) else None),
                    "held_delete": s.get(PendingDelete, t.id) is not None,
                    "file": None if f is None else {"path": f.path_rel, "deleted": f.deleted,
                                                    "published": clock("files", f.sha256_audio, "sha256_audio") is not None,
                                                    "exists": (app.cfg.lib_root / f.path_rel).exists()},
                })
    return out


def peers(app: App) -> list[dict]:
    from sqlalchemy import text

    from ..db.models import SyncPeer

    with app.db.session() as s:
        top = s.scalar(text("SELECT COALESCE(MAX(rowid), 0) FROM oplog"))
        return [{"peer": p.device_id[-6:], "pushed_seq": p.pushed_seq, "oplog_max": top, "pulled_seq": p.pulled_seq,
                 "last_error": p.last_error} for p in s.scalars(select(SyncPeer))]


def main(args, app: App) -> None:
    print(json.dumps({"device": app.identity.device_id[-6:], "peers": peers(app), "tracks": report(app, args.titles)},
                     ensure_ascii=False, indent=1))
