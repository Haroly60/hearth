"""All mutations of synced entities go through here: each changed field becomes an op-log row stamped
with the device HLC, and field_clock tracks the winning stamp per field (field-level LWW)."""

from __future__ import annotations

import json
import time
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .hlc import HLC
from .ids import uuid7
from .models import SYNCED, Base, FieldClock, OpLog

_TABLE_OF = {cls: name for name, (cls, _) in SYNCED.items()}


def now_ms() -> int:
    return time.time_ns() // 1_000_000


@dataclass
class Ctx:
    device_id: str
    user_id: str
    hlc: HLC


def entity_key(obj: Base) -> tuple[str, str]:
    name = _TABLE_OF[type(obj)]
    pk = SYNCED[name][1]
    return name, ":".join(str(getattr(obj, c)) for c in pk)


def _columns(cls: type[Base]) -> list[str]:
    return [c.key for c in cls.__table__.columns]


# rows that may live on this device only (the «Поток» cache, recs/cache.py) until `publish`
LOCAL_CAPABLE = {"tracks", "files", "albums", "covers", "lyrics"}


class Writer:
    def __init__(self, session: Session, ctx: Ctx):
        self.s = session
        self.ctx = ctx
        self._shared: dict[tuple[str, str], bool] = {}

    def _is_shared(self, obj: Base) -> bool:
        k = entity_key(obj)
        if k not in self._shared:
            self._shared[k] = is_published(self.s, obj)
        return self._shared[k]

    def _log(self, entity: str, entity_id: str, field: str, value: Any, hlc: str) -> None:
        self.s.add(
            OpLog(
                op_id=uuid7(),
                device_id=self.ctx.device_id,
                user_id=self.ctx.user_id,
                hlc=hlc,
                entity=entity,
                entity_id=entity_id,
                field=field,
                value_json=json.dumps(value, ensure_ascii=False),
            )
        )
        self.s.merge(FieldClock(entity=entity, entity_id=entity_id, field=field, hlc=hlc))

    def create(self, cls: type[Base], **fields: Any) -> Any:
        obj = cls(**fields)
        # fill python-side defaults so the op-log carries complete rows
        for col in cls.__table__.columns:
            if getattr(obj, col.key) is None and col.default is not None and not callable(col.default.arg):
                setattr(obj, col.key, col.default.arg)
        self.s.add(obj)
        entity, eid = entity_key(obj)
        hlc = self.ctx.hlc.now()
        for c in _columns(cls):
            self._log(entity, eid, c, getattr(obj, c), hlc)
        self._shared[(entity, eid)] = not isinstance(self, LocalWriter)
        return obj

    def update(self, obj: Base, **fields: Any) -> Any:
        entity, eid = entity_key(obj)
        # a row of the «Поток» cache, never published: the change stays here too. Logged alone it made a skeleton
        # row on the other devices, and `publish` then took the row for shared and sent only what changed
        # (owner 2026-12-10: 8 tracks added on the PC never reached the laptop, only their artists / genre)
        local = entity in LOCAL_CAPABLE and not self._is_shared(obj)
        hlc = None
        for k, v in fields.items():
            if getattr(obj, k) == v:
                continue
            hlc = hlc or self.ctx.hlc.now()
            setattr(obj, k, v)
            if not local:
                self._log(entity, eid, k, v, hlc)
        return obj

    def upsert(self, cls: type[Base], key: dict[str, Any], **fields: Any) -> Any:
        obj = self.s.get(cls, tuple(key.values()) if len(key) > 1 else next(iter(key.values())))
        if obj is None:
            return self.create(cls, **key, **fields)
        return self.update(obj, **fields)

    def touch(self, obj: Base, field: str) -> None:
        """Re-log the current value with a fresh HLC (e.g. «оставить» after a remote delete: it must win)."""
        entity, eid = entity_key(obj)
        if entity in LOCAL_CAPABLE and not self._is_shared(obj):
            return
        self._log(entity, eid, field, getattr(obj, field), self.ctx.hlc.now())

    def delete(self, obj: Base) -> Any:
        """Tombstone (deleted=true). Physical removal happens after all devices acknowledged."""
        return self.update(obj, deleted=True)


class LocalWriter(Writer):
    """Writes rows that stay on this device (the «Поток» cache): no op-log, no field clocks.
    Such a row becomes shared only through `publish` (e.g. when the user adds the track to the library)."""

    def _log(self, entity: str, entity_id: str, field: str, value: Any, hlc: str) -> None:
        pass


def is_published(session: Session, obj: Base) -> bool:
    """Was the row created through the op-log (here or on a peer)? Local cache rows were not. The key field is the
    mark: `create` / `publish` log every column, the key included, and nothing ever changes a key — any clock
    at all was fooled by a single leaked change of a cached row."""
    entity, eid = entity_key(obj)
    key = SYNCED[entity][1][0]
    return session.scalar(select(FieldClock.hlc).where(FieldClock.entity == entity, FieldClock.entity_id == eid,
                                                       FieldClock.field == key).limit(1)) is not None


def publish(w: Writer, obj: Base) -> bool:
    """Log every column of a local-only row, so it syncs like any other. No-op for already shared rows."""
    if isinstance(w, LocalWriter) or is_published(w.s, obj):
        return False
    entity, eid = entity_key(obj)
    hlc = w.ctx.hlc.now()
    for c in _columns(type(obj)):
        w._log(entity, eid, c, getattr(obj, c), hlc)
    w._shared[(entity, eid)] = True
    return True


def apply_remote(session: Session, op: OpLog, hlc: HLC) -> bool:
    """Apply an op received from a peer. Returns True if it won (changed local state)."""
    if session.get(OpLog, op.op_id) is not None:
        return False
    hlc.observe(op.hlc)
    session.add(
        OpLog(
            op_id=op.op_id,
            device_id=op.device_id,
            user_id=op.user_id,
            hlc=op.hlc,
            entity=op.entity,
            entity_id=op.entity_id,
            field=op.field,
            value_json=op.value_json,
        )
    )
    if op.entity not in SYNCED:
        return False
    cls, pk = SYNCED[op.entity]
    clock = session.get(FieldClock, (op.entity, op.entity_id, op.field))
    if clock is not None and clock.hlc >= op.hlc:
        return False
    key_vals = op.entity_id.split(":", len(pk) - 1)  # only the last key part may contain ':' (artist names)
    ident = tuple(key_vals) if len(pk) > 1 else key_vals[0]
    obj = session.get(cls, ident)
    if obj is None:
        obj = cls(**dict(zip(pk, key_vals, strict=True)))
        for col in cls.__table__.columns:
            if getattr(obj, col.key) is None and not col.nullable and not col.primary_key:
                d = col.default.arg if col.default is not None and not callable(col.default.arg) else None
                setattr(obj, col.key, d if d is not None else _zero(col.type.python_type))
        session.add(obj)
    setattr(obj, op.field, json.loads(op.value_json))
    if clock is None:
        session.add(FieldClock(entity=op.entity, entity_id=op.entity_id, field=op.field, hlc=op.hlc))
    else:
        clock.hlc = op.hlc
    return True


def _zero(t: type) -> Any:
    return {int: 0, float: 0.0, str: "", bool: False, list: [], dict: {}}.get(t)


def ops_since(session: Session, hlc: str | None, limit: int = 5000) -> list[OpLog]:
    q = select(OpLog).order_by(OpLog.hlc)
    if hlc:
        q = q.where(OpLog.hlc > hlc)
    return list(session.scalars(q.limit(limit)))
