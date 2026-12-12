"""Op-log exchange primitives (SPEC §4), shared by the hub server and the node client.

Cursors are oplog ROWIDs (local receipt order), not HLC: a laptop that was offline for a week delivers ops
with old HLC stamps, and other devices must still get them on their next pull. HLC only decides who wins.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from sqlalchemy import literal_column, select, text, update
from sqlalchemy.orm import Session

from ..db.hlc import HLC
from ..db.models import SYNCED, Base, File, LocalState, OpLog, Track, User
from ..db.ops import apply_remote

# Not personal: the same file/cover/artist row serves every user on the hub (SPEC §4.4)
SHARED = {"files", "covers", "artists"}
PAGE = 2000


def op_to_dict(op: OpLog, seq: int) -> dict:
    return {"seq": seq, "op_id": op.op_id, "device_id": op.device_id, "user_id": op.user_id, "hlc": op.hlc,
            "entity": op.entity, "entity_id": op.entity_id, "field": op.field, "value_json": op.value_json}


def ops_after(s: Session, seq: int, *, user_id: str | None = None, exclude_device: str | None = None,
              limit: int = PAGE) -> tuple[list[dict], int]:
    """Ops with rowid > seq, oldest first. Returns (ops, last rowid scanned) — the cursor advances over
    filtered-out ops too, so a page full of other users' ops does not stall the sync."""
    rid = literal_column("oplog.rowid")
    rows = s.execute(select(OpLog, rid).where(rid > seq).order_by(rid).limit(limit)).all()
    out = []
    last = seq
    for op, r in rows:
        last = r
        if exclude_device and op.device_id == exclude_device:
            continue  # the peer made it, it has it
        if user_id is not None and not visible_to(op, user_id):
            continue
        out.append(op_to_dict(op, r))
    return out, last


REPUSH_KEY = "repush_2026_12_11"


def repush_once(s: Session) -> bool:
    """Send the whole log to every peer again, once (owner 2026-12-10): the hub used to answer a push before its
    commit, so a batch it failed to keep was lost while this device's cursor moved past it. The peer skips the ops
    it has (by op_id); the rest — the lost ones — are applied."""
    from ..db.models import SyncPeer

    if s.get(LocalState, REPUSH_KEY) is not None:
        return False
    for p in s.scalars(select(SyncPeer)):
        p.pushed_seq = 0
    s.add(LocalState(key=REPUSH_KEY, value="1"))
    return True


def visible_to(op: OpLog | dict, user_id: str) -> bool:
    entity = op["entity"] if isinstance(op, dict) else op.entity
    owner = op["user_id"] if isinstance(op, dict) else op.user_id
    return entity in SHARED or owner == user_id


def max_seq(s: Session) -> int:
    return s.scalar(text("SELECT COALESCE(MAX(rowid), 0) FROM oplog")) or 0


def apply_ops(s: Session, ops: list[dict], hlc: HLC, lib_root: Path | None = None) -> int:
    """Apply remote ops in HLC order (within the batch). Idempotent: known op_ids are skipped.
    files.path_rel is where the file lies on THIS disk: a peer's value is kept in the log (to forward)
    but not applied while our copy exists at our own path."""
    won = 0
    for d in sorted(ops, key=lambda o: o["hlc"]):
        if d["entity"] not in SYNCED:
            continue
        if lib_root is not None and d["entity"] == "files" and d["field"] == "path_rel":
            f = s.get(File, d["entity_id"])
            if f is not None and f.path_rel and (lib_root / f.path_rel).exists():
                if s.get(OpLog, d["op_id"]) is None:
                    s.add(OpLog(**{k: d[k] for k in ("op_id", "device_id", "user_id", "hlc", "entity",
                                                     "entity_id", "field", "value_json")}))
                    hlc.observe(d["hlc"])
                continue
        op = OpLog(op_id=d["op_id"], device_id=d["device_id"], user_id=d["user_id"], hlc=d["hlc"],
                   entity=d["entity"], entity_id=d["entity_id"], field=d["field"], value_json=d["value_json"])
        won += apply_remote(s, op, hlc)
        s.flush()
    return won


# ---------------------------------------------------------------- pairing: adopt the hub's user id

_PERSONAL_PK_WITH_USER = [name for name, (_, pk) in SYNCED.items() if pk and pk[0] == "user_id"]


def rehome_user(s: Session, old: str, new: str) -> None:
    """This device's data was created under its own user id; after pairing it belongs to the hub's user.
    Rewrites rows, op-log (entity ids, user_id values) and field clocks so both sides agree on keys."""
    if old == new:
        return
    tables = [cls.__table__ for cls in Base.__subclasses__() if "user_id" in cls.__table__.c]
    for t in tables:
        if t.name == "oplog":
            continue
        s.execute(update(t).where(t.c.user_id == old).values(user_id=new))
    if s.get(User, new) is None:
        s.execute(update(User.__table__).where(User.__table__.c.id == old).values(id=new))
    else:
        s.execute(User.__table__.delete().where(User.__table__.c.id == old))
    s.execute(text("UPDATE oplog SET user_id = :n WHERE user_id = :o"), {"n": new, "o": old})
    for ent in _PERSONAL_PK_WITH_USER + ["users"]:
        for tbl in ("oplog", "field_clock"):
            s.execute(text(f"UPDATE {tbl} SET entity_id = :n || substr(entity_id, length(:o) + 1) "
                           "WHERE entity = :e AND (entity_id = :o OR entity_id LIKE :o || ':%')"),
                      {"n": new, "o": old, "e": ent})
    s.execute(text("UPDATE oplog SET value_json = :n WHERE value_json = :o AND field IN ('user_id', 'id')"),
              {"n": json.dumps(new), "o": json.dumps(old)})
    s.merge(LocalState(key="user_id", value=new))


# ---------------------------------------------------------------- files

def missing_files(s: Session, lib_root: Path, user_id: str) -> list[File]:
    """Files referenced by this user's live library tracks that are not on this device's disk. «Поток» cache
    tracks are not fetched: the cache is per device, the hub drops its copies (2026-12-05: HTTP 404 on every sync
    for old synced buffer tracks)."""
    untrash(s, lib_root)  # brought back on another device: the file is still here, in the trash
    rows = s.scalars(select(File).join(Track, Track.file_hash == File.sha256_audio)
                     .where(Track.user_id == user_id, Track.deleted.is_(False), Track.preview.is_(False),
                            File.deleted.is_(False))
                     .distinct())
    return [f for f in rows if f.path_rel and not (lib_root / f.path_rel).exists()]


def orphan_files(s: Session) -> list[File]:
    """Files no live track (of any user) points to."""
    live = select(Track.file_hash).where(Track.deleted.is_(False))
    return list(s.scalars(select(File).where(File.deleted.is_(False), File.sha256_audio.not_in(live))))


def tombstone_seq(s: Session, file_hash: str) -> int:
    """Rowid of the first op that deleted a track of this file (0 if none is known)."""
    ids = [t for t in s.scalars(select(Track.id).where(Track.file_hash == file_hash))]
    if not ids:
        return 0
    rid = literal_column("oplog.rowid")
    return s.scalar(select(rid).where(OpLog.entity == "tracks", OpLog.entity_id.in_(ids),
                                      OpLog.field == "deleted", OpLog.value_json == "true")
                    .order_by(rid).limit(1)) or 0  # the first tombstone: once everyone has seen it, the file may go


TRASH = ".trash"  # under the library root: the same disk, so moving there and back is a rename
TRASH_DAYS = 30


def trash_path(lib_root: Path, f: File) -> Path:
    return lib_root / TRASH / f.path_rel


def remove_file(lib_root: Path, f: File, trash: bool = True) -> None:
    """Drop the library copy (usually a hardlink — the user's original in ~/Music stays). It waits in the trash
    for 30 days (owner 2026-12-12: «Вернуть» brings the track back with its file), the «Поток» cache (an absolute
    path) and a version the user called wrong go at once. The File row stays as is: it is shared metadata."""
    src = lib_root / f.path_rel
    try:
        if trash and not Path(f.path_rel).is_absolute() and src.exists():
            dst = trash_path(lib_root, f)
            dst.parent.mkdir(parents=True, exist_ok=True)
            src.replace(dst)
            os.utime(dst)  # the 30 days count from now
        else:
            src.unlink(missing_ok=True)
    except OSError:
        pass


def untrash(s: Session, lib_root: Path) -> int:
    """Live tracks whose file waits in the trash (brought back here or on another device): the file goes back."""
    n = 0
    for f in s.scalars(select(File).join(Track, Track.file_hash == File.sha256_audio)
                       .where(Track.deleted.is_(False), File.deleted.is_(False)).distinct()):
        if not f.path_rel or Path(f.path_rel).is_absolute() or (lib_root / f.path_rel).exists():
            continue
        t = trash_path(lib_root, f)
        if t.exists():
            try:
                t.replace(lib_root / f.path_rel)
                n += 1
            except OSError:
                pass
    return n


def empty_trash(lib_root: Path, days: int = TRASH_DAYS) -> int:
    import time

    root, n, edge = lib_root / TRASH, 0, time.time() - days * 86400
    if not root.exists():
        return 0
    for p in sorted(root.rglob("*"), reverse=True):  # files first, then their emptied folders
        try:
            if p.is_file() and p.stat().st_mtime < edge:
                p.unlink()
                n += 1
            elif p.is_dir() and not any(p.iterdir()):
                p.rmdir()
        except OSError:
            pass
    return n


# ---------------------------------------------------------------- same file imported on two devices

def _rank(t: Track) -> tuple:
    """Which of several tracks of ONE file survives: matched metadata, then richer rows, then oldest id."""
    return (t.match_status not in ("auto", "manual"), t.isrc is None, t.palette_json is None, t.added_at or 0, t.id)


def reconcile_same_file(s: Session, w, user_id: str) -> int:
    """Both devices imported the same ~/Music before pairing → two tracks per file. Fold them into one
    (likes, playlists, history move over). Runs on the hub only, so devices never merge "towards" each other."""
    from collections import defaultdict

    from ..library.dedup import merge_tracks

    by_file: dict[str, list[Track]] = defaultdict(list)
    for t in s.scalars(select(Track).where(Track.user_id == user_id, Track.deleted.is_(False))):
        by_file[t.file_hash].append(t)
    n = 0
    for group in by_file.values():
        if len(group) < 2:
            continue
        group.sort(key=_rank)
        merge_tracks(s, w, user_id, group[0].id, [t.id for t in group[1:]])
        n += len(group) - 1
    return n


def missing_covers(s: Session, covers_dir: Path) -> list[tuple[str, str]]:
    from ..db.models import Cover

    return [(c.hash, c.path_rel) for c in s.scalars(select(Cover)) if c.path_rel and not (covers_dir / c.path_rel).exists()]
