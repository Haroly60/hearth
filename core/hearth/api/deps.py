from __future__ import annotations

from collections.abc import Iterator

from fastapi import Request
from sqlalchemy.orm import Session

from ..context import App


def get_app(request: Request) -> App:
    return request.app.state.hearth


def get_session(request: Request) -> Iterator[Session]:
    with request.app.state.hearth.db.session() as s:
        yield s
