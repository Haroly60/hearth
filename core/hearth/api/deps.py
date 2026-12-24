from __future__ import annotations

import json
from collections.abc import Iterator

from fastapi import Request, Response
from sqlalchemy.orm import Session

from .. import memory
from ..context import App


def get_app(request: Request) -> App:
    return request.app.state.hearth


def get_session(request: Request) -> Iterator[Session]:
    """Use as `Depends(get_session, scope="function")`: the commit then happens BEFORE the answer is sent. With the
    default scope it ran after it — a failed commit (database locked, Core closing) still answered 200, and a node
    that pushed ops moved its cursor past ops the hub never kept (owner 2026-12-10: 8 tracks of the PC lost)."""
    with request.app.state.hearth.db.session() as s:
        yield s


def fast_json(data) -> Response:
    """A big list of plain JSON values, encoded once by json.dumps. FastAPI's own path walks every value through
    jsonable_encoder first: for the 1000-track library that was half the answer time (2026-12-22, 94 of 187 ms
    under the profiler). Only for data that is already JSON-native (str/int/float/bool/None/list/dict)."""
    memory.soon()
    return Response(json.dumps(data, ensure_ascii=False, separators=(",", ":")), media_type="application/json")
