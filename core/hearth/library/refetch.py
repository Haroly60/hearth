"""A library track whose file is gone from the disk is turned on (owner 2026-12-20: the file was deleted by hand, ▶ in
the library and in the search both led to the same dead track). The very same file is brought back when it is still
somewhere; only then the song is searched for again (ingest, origin «listen», canon.extra.refetch = the track)."""

from __future__ import annotations

import json
import logging
from pathlib import Path

from sqlalchemy import String, cast, select

from ..context import App
from ..db.models import File, ImportSource, IngestItem, PeerToken, SyncPeer, Track
from ..ingest.canon import Canon
from .probe import audio_hash, probe

log = logging.getLogger("hearth.refetch")


def on_disk(app: App, s, track_id: str | None) -> bool:
    t = s.get(Track, track_id) if track_id else None
    f = s.get(File, t.file_hash) if t is not None and not t.deleted and t.file_hash else None
    return f is not None and bool(f.path_rel) and (app.cfg.lib_root / f.path_rel).exists()


def bring_back(app: App, track_id: str) -> str:
    """«here»: the same file is in its place again. Else how a file found elsewhere is kept: «swap» — under the track,
    nobody has the old one; «copy» — in the «Поток» cache only: the old file is on another device and comes back with
    the sync, and a swap would replace it everywhere."""
    from ..sync import store
    from .scanner import _place_file

    root = app.cfg.lib_root
    with app.db.session() as s:
        store.untrash(s, root)
        if on_disk(app, s, track_id):
            return "here"
        t = s.get(Track, track_id)
        f = s.get(File, t.file_hash) if t is not None and not t.deleted else None
        if f is None or not f.path_rel or Path(f.path_rel).is_absolute():
            return "copy"
        sha, rel = f.sha256_audio, f.path_rel
        sources = list(s.scalars(select(ImportSource.source_path).where(ImportSource.file_hash == sha)))
        others = s.scalar(select(SyncPeer.device_id).limit(1)) or s.scalar(
            select(PeerToken.device_id).where(PeerToken.revoked.is_(False)).limit(1))
    for src in map(Path, sources):
        try:
            if src.exists() and audio_hash(src) == sha:
                _place_file(app, src, rel, probe(src))
                log.info("%s: back from %s", rel, src)
                return "here"
        except Exception as e:  # an unreadable original: the next way
            log.warning("%s from %s: %r", rel, src, e)
    if others:
        got = app.sync.fetch_file(sha, rel) if app.sync is not None else "later"
        if got != "absent":
            return "here" if got == "here" else "copy"
    if app.cfg.library_root and not any(p.is_file() for p in root.rglob("*")):
        return "copy"  # the whole library is gone: a drive that is not connected, not a deleted file
    return "swap"


def canon_of(app: App, s, track_id: str) -> Canon:
    """What to search for; a track that came by an exact link (YouTube, SoundCloud) is fetched by it again."""
    from ..ingest.pipeline import canon_from_track

    canon = canon_from_track(app, track_id)
    canon.extra["refetch"] = track_id
    t = s.get(Track, track_id)
    try:
        note = json.loads(t.match_note or "{}")
    except ValueError:
        note = {}
    if isinstance(note, dict) and note.get("source") == "youtube" and note.get("yt_id"):
        vid = note["yt_id"]
        canon.extra.update(yt_id=vid, yt_channel=note.get("yt_channel"),
                           direct={"source": "youtube", "id": vid, "url": f"https://www.youtube.com/watch?v={vid}"})
        return canon
    it = s.scalar(select(IngestItem).where(IngestItem.track_id == track_id, IngestItem.status == "done",
                                           cast(IngestItem.canon_json, String).contains('"direct"'))
                  .order_by(IngestItem.created_at.desc()).limit(1))
    direct = ((it.canon_json or {}).get("extra") or {}).get("direct") if it is not None else None
    if direct:
        canon.extra["direct"] = direct
    return canon


def last_item(s, user_id: str, track_id: str) -> IngestItem | None:
    its = s.scalars(select(IngestItem).where(IngestItem.user_id == user_id, IngestItem.origin == "listen",
                                             cast(IngestItem.canon_json, String).contains(track_id))
                    .order_by(IngestItem.created_at.desc()))
    return next((i for i in its if ((i.canon_json or {}).get("extra") or {}).get("refetch") == track_id), None)
