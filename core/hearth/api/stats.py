from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..context import App
from ..db.ids import uuid7
from ..db.models import PlayEvent
from .deps import get_app, get_session

router = APIRouter()


class PlayEventBody(BaseModel):
    track_id: str
    started_at: int
    listened_ms: int
    duration_ms: int
    end_reason: Literal["finished", "skipped", "stopped", "next_auto"]
    source: str = "library"
    context_id: str | None = None


@router.post("/play_events")
def play_event(body: PlayEventBody, app: App = Depends(get_app), s: Session = Depends(get_session)):
    app.writer(s).create(PlayEvent, id=uuid7(), user_id=app.user_id, device_id=app.identity.device_id,
                         **body.model_dump())
    return {"ok": True}
