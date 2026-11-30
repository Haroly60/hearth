"""Library originality audit (SPEC §5.6): tracks that turned out to be clean edits get flagged and a
replacement is proposed through ingest (the user confirms in «Проверить»)."""

from __future__ import annotations

from sqlalchemy import select

from ..context import App
from ..db.models import IngestItem, Track
from ..metadata.http import ApiClient
from .canon import CanonResolver
from .pipeline import canon_from_track, new_item


def audit(app: App) -> int:
    api = ApiClient(app.db, app.cfg.user_agent)
    res = CanonResolver(api)
    proposed = 0
    with app.db.session() as s:
        rows = s.execute(select(Track.id, Track.deezer_id, Track.explicit, Track.version_type)
                         .where(Track.user_id == app.user_id, Track.deleted.is_(False))).all()
        pending = {r for (r,) in s.execute(select(IngestItem.replace_track_id).where(
            IngestItem.replace_track_id.is_not(None), IngestItem.status.in_(("proposed", "queued", "review"))))}
    for tid, dz, explicit, vt in rows:
        if tid in pending or not dz or (explicit is not False and vt != "clean"):
            continue
        c = res.deezer.track(str(dz))
        if c is None:
            continue
        alt = res._prefer_explicit(c)
        if alt.source_id == c.source_id or not alt.explicit:
            continue
        with app.db.session() as s:
            app.writer(s).update(s.get(Track, tid), version_type="clean")
        canon = canon_from_track(app, tid)
        canon.explicit = True
        canon.deezer_id = alt.source_id
        canon.preview = alt.preview
        canon.isrc = alt.isrc
        new_item(app, canon.query_text, origin="audit", canon=canon, replace_track_id=tid, status="proposed")
        proposed += 1
    return proposed
