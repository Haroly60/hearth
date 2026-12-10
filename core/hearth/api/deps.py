from __future__ import annotations

from collections.abc import Iterator

from fastapi import Request
from sqlalchemy.orm import Session

from ..context import App


def get_app(request: Request) -> App:
    return request.app.state.hearth


def get_session(request: Request) -> Iterator[Session]:
    """Use as `Depends(get_session, scope="function")`: the commit then happens BEFORE the answer is sent. With the
    default scope it ran after it — a failed commit (database locked, Core closing) still answered 200, and a node
    that pushed ops moved its cursor past ops the hub never kept (owner 2026-12-10: 8 tracks of the PC lost)."""
    with request.app.state.hearth.db.session() as s:
        yield s
