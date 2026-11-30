"""Background jobs (scan / match / analyze) with progress broadcast to UI subscribers."""

from __future__ import annotations

import asyncio
import threading
import traceback
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from typing import Any

from .db.ids import uuid7


@dataclass
class Job:
    id: str
    kind: str
    status: str = "queued"  # queued | running | done | error
    done: int = 0
    total: int = 0
    message: str = ""
    result: dict[str, Any] = field(default_factory=dict)


class Events:
    """Fan-out of events to websocket subscribers (thread-safe publish)."""

    def __init__(self):
        self.loop: asyncio.AbstractEventLoop | None = None
        self.queues: set[asyncio.Queue] = set()

    def publish(self, event: dict) -> None:
        if self.loop is None:
            return
        for q in list(self.queues):
            self.loop.call_soon_threadsafe(q.put_nowait, event)


class JobRunner:
    def __init__(self, events: Events):
        self.events = events
        self.jobs: dict[str, Job] = {}
        self._lock = threading.Lock()  # one heavy job at a time: SQLite + external rate limits

    def submit(self, kind: str, fn: Callable[[Callable[[int, int], None]], dict]) -> Job:
        job = Job(id=uuid7(), kind=kind)
        self.jobs[job.id] = job

        def progress(done: int, total: int) -> None:
            job.done, job.total = done, total
            self.events.publish({"type": "job", "job": asdict(job)})

        def run() -> None:
            with self._lock:
                job.status = "running"
                self.events.publish({"type": "job", "job": asdict(job)})
                try:
                    job.result = fn(progress) or {}
                    job.status = "done"
                except Exception as e:
                    job.status, job.message = "error", repr(e)
                    traceback.print_exc()
                self.events.publish({"type": "job", "job": asdict(job)})
                self.events.publish({"type": "library_changed"})

        threading.Thread(target=run, daemon=True, name=f"job-{kind}").start()
        return job
