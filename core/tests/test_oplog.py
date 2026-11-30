from sqlalchemy import select

from hearth.db.hlc import HLC
from hearth.db.models import FieldClock, OpLog, Track
from hearth.db.ops import Ctx, Writer, apply_remote


def _track(w: Writer, user: str, tid: str = "t1") -> Track:
    return w.create(Track, id=tid, user_id=user, file_hash="h", title="A", artists_json=["X"], duration_ms=1000)


def test_every_field_goes_to_oplog(app):
    with app.db.session() as s:
        w = app.writer(s)
        t = _track(w, app.user_id)
        w.update(t, title="B")
    with app.db.session() as s:
        ops = list(s.scalars(select(OpLog).where(OpLog.entity == "tracks")))
        assert {o.field for o in ops} >= {"id", "title", "artists_json", "duration_ms"}
        titles = [o for o in ops if o.field == "title"]
        assert len(titles) == 2
        assert s.get(FieldClock, ("tracks", "t1", "title")).hlc == max(o.hlc for o in titles)


def test_field_level_lww(app):
    """SPEC §13.2/13.3: different fields both survive; same field -> later HLC wins."""
    with app.db.session() as s:
        _track(app.writer(s), app.user_id)
    peer = HLC("peer", clock=lambda: 10**13)  # far in the future -> wins
    old = HLC("old", clock=lambda: 1)  # far in the past -> loses
    with app.db.session() as s:
        local = s.get(Track, "t1")
        app.writer(s).update(local, title="local title")
        assert apply_remote(s, OpLog(op_id="op-old", device_id="old", user_id=app.user_id, hlc=old.now(),
                                     entity="tracks", entity_id="t1", field="title", value_json='"stale"'), app.hlc) is False
        assert apply_remote(s, OpLog(op_id="op-new", device_id="peer", user_id=app.user_id, hlc=peer.now(),
                                     entity="tracks", entity_id="t1", field="album_id", value_json='"alb"'), app.hlc)
        # duplicate delivery is a no-op
        assert apply_remote(s, OpLog(op_id="op-new", device_id="peer", user_id=app.user_id, hlc=peer.now(),
                                     entity="tracks", entity_id="t1", field="album_id", value_json='"x"'), app.hlc) is False
    with app.db.session() as s:
        t = s.get(Track, "t1")
        assert t.title == "local title" and t.album_id == "alb"


def test_remote_create_of_unknown_row(app):
    hlc = HLC("peer")
    with app.db.session() as s:
        for f, v in [("id", '"t9"'), ("title", '"Remote"'), ("user_id", f'"{app.user_id}"')]:
            apply_remote(s, OpLog(op_id=f"o-{f}", device_id="peer", user_id=app.user_id, hlc=hlc.now(),
                                  entity="tracks", entity_id="t9", field=f, value_json=v), app.hlc)
    with app.db.session() as s:
        assert s.get(Track, "t9").title == "Remote"


def test_writer_ctx_is_device_scoped(app):
    other = Ctx("dev2", app.user_id, HLC("dev2"))
    with app.db.session() as s:
        _track(Writer(s, other), app.user_id, "t2")
    with app.db.session() as s:
        assert {o.device_id for o in s.scalars(select(OpLog).where(OpLog.entity_id == "t2"))} == {"dev2"}
