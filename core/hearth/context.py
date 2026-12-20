"""Process-wide wiring: config + database + this device's identity (user, device, HLC)."""

from __future__ import annotations

import platform
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from sqlalchemy import select

from .config import Config
from .db.hlc import HLC
from .db.ids import uuid7
from .db.models import Device, LocalState, OpLog, User
from .db.ops import Ctx, LocalWriter, Writer, is_published, now_ms
from .db.session import Database


@dataclass
class Identity:
    user_id: str
    device_id: str


class App:
    def __init__(self, cfg: Config | None = None, data_dir: Path | None = None):
        self.cfg = cfg or Config.load(data_dir)
        self.friends = None  # friends.FriendService, set by create_app
        self.sync = None  # sync.service.SyncService, set by itself
        self.cfg.ensure_dirs()
        self.db = Database(self.cfg.db_path)
        self.db.migrate()
        self.identity = self._bootstrap()
        with self.db.session() as s:
            last = s.scalar(select(OpLog.hlc).where(OpLog.device_id == self.identity.device_id)
                            .order_by(OpLog.hlc.desc()).limit(1))
        self.hlc = HLC(self.identity.device_id, last)

    def _bootstrap(self) -> Identity:
        with self.db.session() as s:
            state = {r.key: r.value for r in s.scalars(select(LocalState))}
            if "device_id" in state:
                return Identity(state["user_id"], state["device_id"])
            user_id, device_id = uuid7(), uuid7()
            ctx = Ctx(device_id, user_id, HLC(device_id))
            w = Writer(s, ctx)
            w.create(User, id=user_id, name=self.cfg.user_name, created_at=now_ms())
            w.create(Device, id=device_id, user_id=user_id, name=self.cfg.device_name,
                     platform=platform.system().lower(), role=self.cfg.role)
            s.add_all([LocalState(key="user_id", value=user_id), LocalState(key="device_id", value=device_id)])
            return Identity(user_id, device_id)

    @cached_property
    def ctx(self) -> Ctx:
        return Ctx(self.identity.device_id, self.identity.user_id, self.hlc)

    def set_user(self, user_id: str) -> None:
        """After pairing: this device now acts for the hub's user (rows were rehomed already)."""
        self.identity.user_id = user_id
        self.__dict__.pop("ctx", None)

    @property
    def user_id(self) -> str:
        return self.identity.user_id

    def writer(self, session) -> Writer:
        return Writer(session, self.ctx)

    def local_writer(self, session) -> LocalWriter:
        return LocalWriter(session, self.ctx)

    def writer_for(self, session, obj) -> Writer:
        """The op-log writer, or the local one for rows of the «Поток» cache (they must not sync)."""
        return self.writer(session) if obj is None or is_published(session, obj) else self.local_writer(session)
