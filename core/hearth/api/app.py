from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .. import __version__
from ..context import App
from ..jobs import Events, JobRunner
from ..memory import give_back
from . import (
    artists,
    complaints,
    dedup,
    favorites,
    ingest,
    library,
    listen,
    peers,
    player,
    playlists,
    recs,
    share,
    stats,
    update,
)
from .deps import get_app
from .guard import Guard


class ScanBody(BaseModel):
    path: str
    match: bool = True
    analyze: bool = True


def _start_maintenance(app: App, publish) -> None:
    """A minute after start and then daily: old external-API responses out, the DB file shrunk if worth it."""
    import logging
    import threading
    import time

    from ..library.genres import backfill as backfill_genres
    from ..metadata.http import compact_if_worth, prune_cache

    log = logging.getLogger("hearth.maintenance")

    def loop() -> None:
        time.sleep(60)  # let start-up work (sync, flow, ingest) go first
        while True:
            try:
                rows, size = prune_cache(app.db)
                packed = compact_if_worth(app.db)
                if rows or packed:
                    log.info("http cache: -%d responses (%.1f MB)%s", rows, size / 1_048_576, ", db compacted" if packed else "")
                from ..library.dedup import merge_same_albums

                if (n := merge_same_albums(app)):
                    log.info("albums: %d same-title copies merged", n)
                from ..library.regroup import back_to_albums

                if (n := back_to_albums(app)):
                    log.info("albums: %d tracks back from their singles", n)
                from ..metadata.matcher import other_releases_back

                if (n := other_releases_back(app)):
                    log.info("match: %d tracks matched to another release back to their tags («Проверить»)", n)
                from ..library.genres import backfill_covers, genius_covers

                if (n := backfill_covers(app)):
                    log.info("covers: %d albums", n)
                if (m := genius_covers(app)):
                    log.info("covers: %d albums from Genius", m)
                if n or m:
                    publish({"type": "library_changed"})
                from ..library.credits import bring_back, older

                back = bring_back(app)
                if (n := back + older(app)):
                    log.info("credits: %d tracks got their artists back, %d from Genius", back, n - back)
                    publish({"type": "library_changed"})
                from ..library.remove import apply_held
                from ..sync.store import empty_trash

                if (n := apply_held(app)):
                    log.info("deletes: %d held deletes from another device applied (into the trash)", n)
                if (n := empty_trash(app.cfg.lib_root)):
                    log.info("trash: %d files older than 30 days removed", n)
                from ..library.order import lift_new

                if (n := lift_new(app)):
                    log.info("order: %d tracks dragged to the top let new downloads above them", n)
                from ..library.genres import backfill_palettes, recolour_covers

                if (n := recolour_covers(app)):
                    log.info("colours: %d covers got their bright spot", n)

                if (n := backfill_palettes(app)):
                    log.info("colours: %d tracks from their album cover", n)
                filled = backfill_genres(app)  # tracks with a Deezer id but no genre (≤ 200 a day, cached requests)
                if filled:
                    log.info("genres: %d tracks", filled)
            except Exception as e:  # a locked DB etc.: try again tomorrow
                log.warning("maintenance: %s", e)
            try:  # the packaged app: a newer yt-dlp for the next start (YouTube breaks old ones)
                from .. import ytdlp_addon

                ytdlp_addon.update()
            except Exception as e:
                log.warning("yt-dlp update: %s", e)
            give_back()  # after the start and this round
            time.sleep(86_400)

    threading.Thread(target=loop, name="maintenance", daemon=True).start()


def create_app(hearth: App | None = None, start_workers: bool = True) -> FastAPI:
    events = Events()

    @asynccontextmanager
    async def lifespan(api: FastAPI):
        events.loop = asyncio.get_running_loop()
        if start_workers:
            from ..library.artist_photos import drop_genius_placeholders

            drop_genius_placeholders(api.state.hearth)  # before the window asks for photos and sync offers them
            api.state.ingest.start()
            api.state.sync.start()
            api.state.friends.start()
            api.state.flow.start()
            _start_maintenance(api.state.hearth, events.publish)
            if os.environ.get("HEARTH_KEEPER"):  # started by the window, may outlive it
                from ..player.desk import Quiet

                now = lambda: getattr(api.state, "player", None)  # noqa: E731
                Quiet(lambda: bool(events.queues) or bool(now() and now().out), lambda: bool(now() and now().playing), player.leave)
        yield
        if p := getattr(api.state, "player", None):
            await asyncio.to_thread(p.close)  # what was heard is written down, the queue is saved
            if p.desk:
                p.desk.close()
        api.state.sync.stop()

    api = FastAPI(title="Hearth Core", version=__version__, lifespan=lifespan)
    api.state.hearth = hearth or App()
    api.state.events = events
    api.state.jobs = JobRunner(events)
    from ..ingest.worker import IngestWorker

    api.state.ingest = IngestWorker(api.state.hearth, events.publish)
    from ..sync.service import SyncService

    api.state.sync = SyncService(api.state.hearth, events.publish)
    from ..friends import FriendService

    api.state.friends = FriendService(api.state.hearth, events.publish)
    from ..recs.service import FlowService

    api.state.flow = FlowService(api.state.hearth, api.state.sync, api.state.ingest.kick)
    # UI is served from file:// or the vite dev server, so every origin may read the answers — but only a request of
    # the app's own window gets one (guard.py; its header must not be in allow_headers). CORS stays outermost:
    # preflights carry no key.
    api.add_middleware(Guard)
    api.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["content-type", "range"])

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
    api.include_router(player.router)
    api.include_router(recs.router)
    api.include_router(update.router)
    api.include_router(artists.router)
    api.include_router(listen.router)
    api.include_router(complaints.router)
    api.include_router(share.router)
    return api
