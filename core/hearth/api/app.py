from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .. import __version__
from ..context import App
from ..jobs import Events, JobRunner
from . import artists, dedup, favorites, ingest, library, peers, playlists, recs, stats, update
from .deps import get_app


class ScanBody(BaseModel):
    path: str
    match: bool = True
    analyze: bool = True


def create_app(hearth: App | None = None, start_workers: bool = True) -> FastAPI:
    events = Events()

    @asynccontextmanager
    async def lifespan(api: FastAPI):
        events.loop = asyncio.get_running_loop()
        if start_workers:
            api.state.ingest.start()
            api.state.sync.start()
            api.state.flow.start()
        yield
        api.state.sync.stop()

    api = FastAPI(title="Hearth Core", version=__version__, lifespan=lifespan)
    api.state.hearth = hearth or App()
    api.state.events = events
    api.state.jobs = JobRunner(events)
    from ..ingest.worker import IngestWorker

    api.state.ingest = IngestWorker(api.state.hearth, events.publish)
    from ..sync.service import SyncService

    api.state.sync = SyncService(api.state.hearth, events.publish)
    from ..recs.service import FlowService

    api.state.flow = FlowService(api.state.hearth, api.state.sync, api.state.ingest.kick)
    # UI is served from file:// or the vite dev server; the API itself only listens on localhost.
    api.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

    @api.get("/health")
    def health(app: App = Depends(get_app)):
        return {"status": "ok", "version": __version__, "role": app.cfg.role,
                "device_id": app.identity.device_id, "user_id": app.user_id}

    @api.post("/library/import")
    def start_import(body: ScanBody, app: App = Depends(get_app)):
        from ..pipeline import full_import

        job = api.state.jobs.submit("import", lambda progress: full_import(
            app, Path(body.path), match=body.match, analyze=body.analyze, progress=progress))
        return {"job_id": job.id}

    @api.post("/library/match")
    def start_match(app: App = Depends(get_app)):
        from ..metadata.matcher import Matcher

        def run(progress):
            r = Matcher(app).run(progress=progress)
            return {"auto": r.auto, "review": r.review, "unmatched": r.unmatched, "errors": len(r.errors)}

        return {"job_id": api.state.jobs.submit("match", run).id}

    @api.get("/jobs")
    def jobs():
        return list(api.state.jobs.jobs.values())

    @api.websocket("/ws")
    async def ws(sock: WebSocket):
        await sock.accept()
        q: asyncio.Queue = asyncio.Queue()
        events.queues.add(q)
        try:
            while True:
                await sock.send_json(await q.get())
        except WebSocketDisconnect:
            pass
        finally:
            events.queues.discard(q)

    api.include_router(library.router)
    api.include_router(playlists.router)
    api.include_router(stats.router)
    api.include_router(favorites.router)
    api.include_router(ingest.router)
    api.include_router(dedup.router)
    api.include_router(peers.router)
    api.include_router(recs.router)
    api.include_router(update.router)
    api.include_router(artists.router)
    return api
