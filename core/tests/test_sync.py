"""SPEC §13: sync scenarios with two (three, for the friend) Core instances in one process."""

import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from hearth.api.app import create_app
from hearth.config import Config
from hearth.context import App
from hearth.db.fracindex import key_between as between
from hearth.db.ids import uuid7
from hearth.db.models import Album, File, PlayEvent, Playlist, PlaylistItem, SyncPeer, Track
from hearth.db.ops import Ctx, Writer, now_ms
from hearth.library.scanner import scan
from hearth.sync import store
from hearth.sync.client import PairError, SyncClient, pair
from hearth.sync.net import own_cert_pem
from hearth.sync.server import create_sync_app, gc_hub_files

from .conftest import make_mp3


def mk(tmp_path, name) -> App:
    return App(Config(data_dir=tmp_path / name, device_name=name))


@pytest.fixture
def pc(tmp_path):
    hub = mk(tmp_path, "pc")
    hub.cfg.role = "hub"
    return hub


def connect(hub: App, node: App, user_id: str | None = None, raise_server: bool = True) -> SyncClient:
    # raise_server=False: the node sees only the HTTP answer, as over the network
    http = TestClient(create_sync_app(hub), raise_server_exceptions=raise_server)
    hub.pairing.on_request = lambda r: hub.pairing.answer(r.id, True)
    code, _ = hub.pairing.new(user_id or hub.user_id)
    peer = pair(node, "https://testserver", code, http=http, cert=own_cert_pem(hub))
    return SyncClient(node, peer.device_id, http=http)


def tracks(app: App, **where) -> list[Track]:
    with app.db.session() as s:
        q = select(Track).where(Track.deleted.is_(False), *[getattr(Track, k) == v for k, v in where.items()])
        rows = list(s.scalars(q))
        s.expunge_all()
        return rows


def edit(app: App, fn):
    with app.db.session() as s:
        fn(s, app.writer(s))


def test_pairing_rejects_bad_code_and_rehomes_user(pc, tmp_path):
    lap = mk(tmp_path, "laptop")
    with pytest.raises(PairError):
        pair(lap, "https://testserver", "000000", http=TestClient(create_sync_app(pc)), cert=own_cert_pem(pc))
    old = lap.user_id
    make_mp3(tmp_path / "m/a.mp3", "A", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")
    connect(pc, lap)
    assert lap.user_id == pc.user_id != old
    assert list(lap.cfg.data_dir.glob("hearth.db.before-pair-*.bak"))
    assert tracks(lap)[0].user_id == pc.user_id
    # the app restarts fine with the adopted identity
    assert App(lap.cfg).user_id == pc.user_id


def test_1_track_added_offline_reaches_hub_with_file(pc, tmp_path):
    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap)
    make_mp3(tmp_path / "m/a.mp3", "Offline song", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")  # "ПК выключен": nothing is sent yet
    rep = sync.run_once()
    assert not rep.errors and rep.uploaded == 1
    [t] = tracks(pc, title="Offline song")
    with pc.db.session() as s:
        f = s.get(File, t.file_hash)
        assert (pc.cfg.lib_root / f.path_rel).exists()


def test_2_3_field_level_lww(pc, tmp_path):
    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap)
    make_mp3(tmp_path / "m/a.mp3", "Orig", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")
    sync.run_once()
    tid = tracks(lap)[0].id
    # 2: title on the laptop, album on the PC, both offline
    edit(lap, lambda s, w: w.update(s.get(Track, tid), title="Laptop title"))
    def move_album(s, w):
        a = w.create(Album, id=uuid7(), user_id=pc.user_id, title="PC album", artists_json=["Art"])
        w.update(s.get(Track, tid), album_id=a.id)
    edit(pc, move_album)
    sync.run_once()
    for app in (pc, lap):
        [t] = tracks(app)
        with app.db.session() as s:
            assert t.title == "Laptop title" and s.get(Album, t.album_id).title == "PC album"
    # 3: same field on both: the later HLC wins everywhere
    edit(lap, lambda s, w: w.update(s.get(Track, tid), title="earlier"))
    time.sleep(0.01)
    edit(pc, lambda s, w: w.update(s.get(Track, tid), title="later"))
    sync.run_once()
    assert tracks(pc)[0].title == tracks(lap)[0].title == "later"


def _playlist_order(app: App, pid: str) -> list[str]:
    with app.db.session() as s:
        items = s.scalars(select(PlaylistItem).where(PlaylistItem.playlist_id == pid, PlaylistItem.deleted.is_(False)))
        return [i.track_id for i in sorted(items, key=lambda i: (i.position_key, i.id))]


def test_4_5_playlists_merge(pc, tmp_path):
    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap)
    for i in range(4):
        make_mp3(tmp_path / f"m/{i}.mp3", f"T{i}", "Art", "Alb", 300 + 50 * i, track=i + 1)
    scan(lap, tmp_path / "m")
    ids = [t.id for t in sorted(tracks(lap), key=lambda t: t.track_no)]
    pid = uuid7()
    item = {}

    def mkpl(s, w):
        w.create(Playlist, id=pid, user_id=lap.user_id, name="Mix", created_at=now_ms())
        key = None
        for tid in ids[:3]:
            key = between(key, None)
            item[tid] = w.create(PlaylistItem, id=uuid7(), playlist_id=pid, track_id=tid, position_key=key,
                                 added_at=now_ms()).id
    edit(lap, mkpl)
    sync.run_once()
    # 4: laptop adds T3, PC removes T1
    edit(lap, lambda s, w: w.create(PlaylistItem, id=uuid7(), playlist_id=pid, track_id=ids[3],
                                    position_key=between(_last_key(s, pid), None), added_at=now_ms()))
    edit(pc, lambda s, w: w.delete(s.get(PlaylistItem, item[ids[1]])))
    sync.run_once()
    assert _playlist_order(pc, pid) == _playlist_order(lap, pid) == [ids[0], ids[2], ids[3]]
    # 5: both move different items to the very front at the same time
    first = lambda s: min(i.position_key for i in s.scalars(select(PlaylistItem).where(  # noqa: E731
        PlaylistItem.playlist_id == pid, PlaylistItem.deleted.is_(False))))
    edit(lap, lambda s, w: w.update(s.get(PlaylistItem, item[ids[2]]), position_key=between(None, first(s))))
    edit(pc, lambda s, w: w.update(s.get(PlaylistItem, _item_of(s, pid, ids[3])), position_key=between(None, first(s))))
    sync.run_once()
    a, b = _playlist_order(pc, pid), _playlist_order(lap, pid)
    assert a == b and set(a) == {ids[0], ids[2], ids[3]}


def _last_key(s, pid):
    return max(i.position_key for i in s.scalars(select(PlaylistItem).where(PlaylistItem.playlist_id == pid)))


def _item_of(s, pid, tid):
    return s.scalar(select(PlaylistItem.id).where(PlaylistItem.playlist_id == pid, PlaylistItem.track_id == tid))


def test_6_delete_goes_everywhere_into_the_trash(pc, tmp_path):
    """owner 2026-12-12: a delete applies on every device at once; the file waits 30 days in the trash."""
    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap)
    make_mp3(tmp_path / "m/a.mp3", "Gone", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")
    sync.run_once()
    t = tracks(pc)[0]
    with pc.db.session() as s:
        f = s.get(File, t.file_hash)
        rel, trash = f.path_rel, store.trash_path(pc.cfg.lib_root, f)
    edit(pc, lambda s, w: w.delete(s.get(Track, t.id)))
    assert gc_hub_files(pc) == 0  # the laptop has not seen the tombstone yet: keep the file
    assert (pc.cfg.lib_root / rel).exists()
    sync.run_once()
    assert tracks(lap) == [] and not (lap.cfg.lib_root / rel).exists()  # no question asked
    assert (lap.cfg.lib_root / store.TRASH / rel).exists()
    c = TestClient(create_app(lap, start_workers=False))
    assert [r["title"] for r in c.get("/library/trash").json()] == ["Gone"]
    sync.run_once()
    assert gc_hub_files(pc) == 1 and not (pc.cfg.lib_root / rel).exists() and trash.exists()
    assert store.empty_trash(pc.cfg.lib_root, days=0) == 1 and not trash.exists()


def test_6b_restore_brings_it_back_everywhere_with_its_file(pc, tmp_path):
    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap)
    make_mp3(tmp_path / "m/a.mp3", "Keep me", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")
    sync.run_once()
    tid = tracks(pc)[0].id
    with pc.db.session() as s:
        rel = s.get(File, tracks(pc)[0].file_hash).path_rel
    edit(pc, lambda s, w: w.delete(s.get(Track, tid)))
    sync.run_once()
    sync.run_once()
    gc_hub_files(pc)
    assert not (pc.cfg.lib_root / rel).exists() and not (lap.cfg.lib_root / rel).exists()
    c = TestClient(create_app(lap, start_workers=False))
    assert c.post("/library/restore", json={"ids": [tid]}).json() == {"restored": 1}
    assert (lap.cfg.lib_root / rel).exists() and c.get("/library/trash").json() == []
    sync.run_once()
    with pc.db.session() as s:
        store.untrash(s, pc.cfg.lib_root)
    assert [t.title for t in tracks(pc)] == [t.title for t in tracks(lap)] == ["Keep me"]
    assert (pc.cfg.lib_root / rel).exists()


def test_6c_held_deletes_of_old_versions_apply(pc):
    from hearth.db.models import PendingDelete
    from hearth.library.remove import apply_held

    with pc.db.session() as s:
        w = pc.writer(s)
        t = w.create(Track, id=uuid7(), user_id=pc.user_id, file_hash="x", title="Asked", artists_json=["A"],
                     duration_ms=1000, match_status="none", added_at=now_ms())
        s.add(PendingDelete(track_id=t.id, device_id="other", hlc="0", at=0))
    assert apply_held(pc) == 1 and apply_held(pc) == 0
    assert tracks(pc) == []


def test_7_interrupted_transfers_resume_and_verify(pc, tmp_path):
    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap)
    make_mp3(tmp_path / "m/a.mp3", "Big", "Art", "Alb", 300, secs=20)
    scan(pc, tmp_path / "m")  # the file lives on the PC
    [t] = tracks(pc)
    with pc.db.session() as s:
        f = s.get(File, t.file_hash)
        src, rel = pc.cfg.lib_root / f.path_rel, f.path_rel
    data = src.read_bytes()
    # download broke halfway
    part = lap.cfg.staging_dir / "sync" / f"{t.file_hash}.part"
    part.parent.mkdir(parents=True, exist_ok=True)
    part.write_bytes(data[: len(data) // 2])
    rep = sync.run_once()
    assert rep.downloaded == 1 and (lap.cfg.lib_root / rel).read_bytes() == data and not part.exists()
    # a corrupted partial download is thrown away (hash check), then fetched again whole
    (lap.cfg.lib_root / rel).unlink()
    part.write_bytes(b"\0" * 1000)
    assert sync.run_once().errors  # first attempt: mismatch
    assert sync.run_once().downloaded == 1 and (lap.cfg.lib_root / rel).read_bytes() == data
    # upload broke halfway: the hub keeps the bytes, the laptop sends only the rest
    make_mp3(tmp_path / "m2/b.mp3", "Up", "Art", "Alb", 500, secs=20)
    scan(lap, tmp_path / "m2")
    [u] = tracks(lap, title="Up")
    with lap.db.session() as s:
        up = lap.cfg.lib_root / s.get(File, u.file_hash).path_rel
    hub_part = pc.cfg.staging_dir / "sync" / f"{u.file_hash}.part"
    hub_part.parent.mkdir(parents=True, exist_ok=True)
    hub_part.write_bytes(up.read_bytes()[:5000])
    assert sync.run_once().uploaded == 1
    with pc.db.session() as s:
        assert (pc.cfg.lib_root / s.get(File, u.file_hash).path_rel).read_bytes() == up.read_bytes()


def test_8_offline_listening_week_without_duplicates(pc, tmp_path):
    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap)
    make_mp3(tmp_path / "m/a.mp3", "A", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")
    tid = tracks(lap)[0].id
    week_ago = now_ms() - 7 * 86_400_000

    def listen(s, w):
        for d in range(7):
            w.create(PlayEvent, id=uuid7(), user_id=lap.user_id, device_id=lap.identity.device_id, track_id=tid,
                     started_at=week_ago + d * 86_400_000, listened_ms=1000, duration_ms=3000,
                     end_reason="finished", source="album")
    edit(lap, listen)
    sync.run_once()
    with lap.db.session() as s:  # simulate a lost ack: the laptop sends everything again
        s.get(SyncPeer, sync.peer_id).pushed_seq = 0
    sync.run_once()
    with pc.db.session() as s:
        assert len(list(s.scalars(select(PlayEvent)))) == 7


def test_8b_ops_created_offline_with_old_hlc_still_reach_third_device(pc, tmp_path):
    """Cursor = receipt order: the phone already pulled past these HLCs, it must still get them."""
    lap, phone = mk(tmp_path, "laptop"), mk(tmp_path, "phone")
    s_lap = connect(pc, lap)
    s_phone = connect(pc, phone)
    make_mp3(tmp_path / "m/a.mp3", "Old", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")  # created "a week ago" (before the phone's next sync)
    edit(pc, lambda s, w: w.create(Playlist, id=uuid7(), user_id=pc.user_id, name="new on pc", created_at=now_ms()))
    s_phone.run_once()
    s_lap.run_once()
    s_phone.run_once()
    assert [t.title for t in tracks(phone)] == ["Old"]


def test_9_friend_gets_nothing_of_mine(pc, tmp_path):
    lap = mk(tmp_path, "laptop")
    s_lap = connect(pc, lap)
    make_mp3(tmp_path / "m/a.mp3", "Mine", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")
    edit(lap, lambda s, w: w.create(Playlist, id=uuid7(), user_id=lap.user_id, name="my secret", created_at=now_ms()))
    s_lap.run_once()
    friend_id = uuid7()
    fr = mk(tmp_path, "friend")
    s_fr = connect(pc, fr, user_id=friend_id)
    assert fr.user_id == friend_id
    s_fr.run_once()
    with fr.db.session() as s:
        assert list(s.scalars(select(Track))) == [] and list(s.scalars(select(Playlist))) == []
    # and the friend cannot push into my library
    with fr.db.session() as s:
        Writer(s, Ctx(fr.identity.device_id, pc.user_id, fr.hlc)).create(
            Playlist, id=uuid7(), user_id=pc.user_id, name="spoof", created_at=now_ms())
    assert s_fr.run_once().errors
    with pc.db.session() as s:
        assert "spoof" not in [p.name for p in s.scalars(select(Playlist))]
    assert store.visible_to({"entity": "files", "user_id": friend_id}, pc.user_id)


def test_same_music_imported_on_both_devices(pc, tmp_path):
    """The user's case: ~/Music imported on the laptop (matched, covers) AND on the PC before pairing."""
    import io

    from PIL import Image

    from hearth.db.models import Cover, Like
    from hearth.library.covers import store_cover

    for i in range(3):
        make_mp3(tmp_path / f"m/{i}.mp3", f"Song {i}", "Art", "Alb", 300 + 100 * i, track=i + 1)
    lap = mk(tmp_path, "laptop")
    scan(lap, tmp_path / "m")
    scan(pc, tmp_path / "m")  # the PC has the very same files
    buf = io.BytesIO()
    Image.new("RGB", (600, 600), (200, 40, 90)).save(buf, "JPEG")
    liked = tracks(lap, title="Song 1")[0].id

    def enrich(s, w):  # only the laptop has matched metadata, a cover and a like
        cov = store_cover(s, w, lap.cfg.covers_dir, buf.getvalue(), "deezer")
        for t in s.scalars(select(Track)):
            w.update(t, match_status="auto", isrc=f"XX{t.title[-1]}")
            w.update(s.get(Album, t.album_id), cover_file_hash=cov.hash)
        w.upsert(Like, {"user_id": lap.user_id, "track_id": liked}, value=1, hlc=lap.hlc.now())
    edit(lap, enrich)
    sync = connect(pc, lap)
    rep = sync.run_once()
    assert not rep.errors, rep.errors
    assert rep.merged == 3 and rep.uploaded == 0  # the PC already has the audio
    sync.run_once()
    for app in (pc, lap):
        ts = tracks(app)
        assert len(ts) == 3 and all(t.match_status == "auto" for t in ts), app.cfg.device_name
        with app.db.session() as s:
            albums = list(s.scalars(select(Album).where(Album.deleted.is_(False))))
            assert len(albums) == 1
            cov = s.get(Cover, albums[0].cover_file_hash)
            assert (app.cfg.covers_dir / cov.path_rel).exists()
            assert s.get(Like, (pc.user_id, liked)).value == 1
            for t in ts:  # every file is still where this device keeps it
                assert (app.cfg.lib_root / s.get(File, t.file_hash).path_rel).exists()


def test_file_the_hub_lacks_is_not_a_sync_failure(pc, tmp_path):
    """2026-12-05: «Поток» cache files synced long ago and dropped on the hub gave HTTP 404 on every sync, and
    «последний синк» stopped moving. Cache files are not fetched; a library file the hub lacks is just waited for."""
    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap)
    make_mp3(tmp_path / "m/a.mp3", "Cached", "Art", "Alb", 300)
    make_mp3(tmp_path / "m/b.mp3", "Lib", "Art", "Alb", 340)
    scan(pc, tmp_path / "m")
    edit(pc, lambda s, w: w.update(s.scalar(select(Track).where(Track.title == "Cached")), preview=True))
    with pc.db.session() as s:  # neither file is on the hub's disk any more
        for f in s.scalars(select(File)):
            (pc.cfg.lib_root / f.path_rel).unlink()
    rep = sync.run_once()
    assert not rep.errors and rep.unavailable == 1 and rep.downloaded == 0
    with lap.db.session() as s:
        assert s.get(SyncPeer, sync.peer_id).last_sync_at


def _flow_find(node: App, tmp_path, title: str) -> str:
    """A «Поток» find: a local row in the cache, not synced."""
    from hearth.ingest.canon import Canon
    from hearth.ingest.pipeline import Ingest

    p = make_mp3(tmp_path / f"dl/{title}.mp3", title, "Clonnex", "Alb", 330)
    return Ingest(node, sources=[]).import_file(p, Canon(title=title, artists=["Clonnex"], album="Alb"), 1.0, preview=True)


def test_flow_track_changed_in_the_cache_then_added_reaches_the_hub_whole(pc, tmp_path):
    """owner 2026-12-10: 8 tracks added on the PC were skeletons on the laptop (only artists / genre came)."""
    from hearth.recs import cache

    win = mk(tmp_path, "win")
    sync = connect(pc, win)
    tid = _flow_find(win, tmp_path, "NEW RAG")
    with win.db.session() as s:  # changes while it sits in the cache (an alias note, the genre backfill)
        t = s.get(Track, tid)
        win.writer(s).update(t, artists_json=["CLONNEX"], genre="rap")
    sync.run_once()
    assert tracks(pc, id=tid) == []  # nothing of a cached track leaves the device
    assert cache.promote(win, tid)
    rep = sync.run_once()
    assert not rep.errors and rep.uploaded == 1
    [t] = tracks(pc, id=tid)
    assert (t.title, t.artists_json, t.genre, t.user_id, t.preview) == ("NEW RAG", ["CLONNEX"], "rap", pc.user_id, False)
    with pc.db.session() as s:
        f = s.get(File, t.file_hash)
        assert f is not None and (pc.cfg.lib_root / f.path_rel).exists()


def test_tracks_broken_by_the_old_bug_are_republished(pc, tmp_path):
    from hearth.db.ops import Writer
    from hearth.recs.cache import republish_lost

    win = mk(tmp_path, "win")
    sync = connect(pc, win)
    tid = _flow_find(win, tmp_path, "так похуй")
    with win.db.session() as s:  # what the old code did: a leaked change, then a promote that sent only two fields
        t = s.get(Track, tid)
        w, hlc = Writer(s, win.ctx), win.ctx.hlc.now()
        t.genre = "rap"
        w._log("tracks", tid, "genre", "rap", hlc)
        t.preview, t.added_at = False, now_ms()
        w._log("tracks", tid, "preview", False, win.ctx.hlc.now())
        w._log("tracks", tid, "added_at", t.added_at, win.ctx.hlc.now())
        f = s.get(File, t.file_hash)
        dst = win.cfg.lib_root / "Clonnex/Alb/так похуй.mp3"
        dst.parent.mkdir(parents=True, exist_ok=True)
        (win.cfg.lib_root / f.path_rel).replace(dst)
        f.path_rel = "Clonnex/Alb/так похуй.mp3"
    sync.run_once()
    with pc.db.session() as s:
        assert s.get(Track, tid).title == ""  # the skeleton the laptop had
    assert republish_lost(win) == 1
    assert republish_lost(win) == 0
    rep = sync.run_once()
    assert not rep.errors and rep.uploaded == 1
    [t] = tracks(pc, id=tid)
    assert (t.title, t.user_id, t.genre) == ("так похуй", pc.user_id, "rap")
    with pc.db.session() as s:
        assert (pc.cfg.lib_root / s.get(File, t.file_hash).path_rel).exists()


def test_library_track_with_its_file_left_in_the_cache_is_sent_with_the_file(pc, tmp_path):
    """2026-12-10, «Surname»: the first repair sent the track and skipped its file (still in the «Поток» cache)."""
    from hearth.db.ops import Writer, publish
    from hearth.recs.cache import republish_lost

    win = mk(tmp_path, "win")
    sync = connect(pc, win)
    tid = _flow_find(win, tmp_path, "так похуй")
    with win.db.session() as s:  # in the library, the file still in the cache, only the track's row went out
        t = s.get(Track, tid)
        t.preview, t.added_at = False, now_ms()
        publish(Writer(s, win.ctx), t)
        cached = s.get(File, t.file_hash).path_rel
    assert cached.startswith("/")
    sync.run_once()
    with pc.db.session() as s:
        assert s.get(Track, tid).title == "так похуй" and s.get(File, s.get(Track, tid).file_hash) is None
    assert republish_lost(win) == 1
    assert republish_lost(win) == 0
    with win.db.session() as s:
        f = s.get(File, s.get(Track, tid).file_hash)
        assert not f.path_rel.startswith("/") and (win.cfg.lib_root / f.path_rel).exists()
    rep = sync.run_once()
    assert not rep.errors and rep.uploaded == 1
    with pc.db.session() as s:
        f = s.get(File, s.get(Track, tid).file_hash)
        assert f is not None and (pc.cfg.lib_root / f.path_rel).exists()


def test_push_the_hub_failed_to_keep_is_sent_again(pc, tmp_path, monkeypatch):
    """Owner 2026-12-10: tracks added on the PC one night never reached the laptop — the hub answered the push,
    then its commit failed; the PC's cursor had moved past those ops. Now the hub's failure is an error the node
    sees (cursor stays), and the log already lost that way goes once more (repush_once)."""
    from sqlalchemy.orm import Session

    from hearth.db.models import SyncPeer
    from hearth.sync import store

    lap = mk(tmp_path, "laptop")
    sync = connect(pc, lap, raise_server=False)
    make_mp3(tmp_path / "m/a.mp3", "Night song", "Art", "Alb", 300)
    scan(lap, tmp_path / "m")
    real, real_apply = Session.commit, store.apply_ops
    calls = {"pushed": False, "failed": 0}

    def applied(*a, **k):  # the hub took the pushed ops into its session...
        calls["pushed"] = True
        return real_apply(*a, **k)

    hub_db = str(pc.cfg.db_path)

    def locked(self):  # ...and then failed to commit them (the hub's database only: the node commits too, in between)
        if calls["pushed"] and not calls["failed"] and hub_db in str(self.get_bind().url):
            calls["failed"] += 1
            raise RuntimeError("database is locked")
        return real(self)
    monkeypatch.setattr(store, "apply_ops", applied)
    monkeypatch.setattr(Session, "commit", locked)
    rep = sync.run_once()
    monkeypatch.setattr(Session, "commit", real)
    assert calls["failed"] and rep.errors  # the node knows the push did not go through
    assert sync.run_once().errors == []
    assert tracks(pc, title="Night song")

    # the log lost before the fix: the cursor already past the ops
    make_mp3(tmp_path / "m/b.mp3", "Lost song", "Art", "Alb", 400)
    scan(lap, tmp_path / "m")
    with lap.db.session() as s:
        for p in s.scalars(select(SyncPeer)):
            p.pushed_seq = store.max_seq(s)
    sync.run_once()
    assert not tracks(pc, title="Lost song")
    with lap.db.session() as s:
        assert store.repush_once(s) and not store.repush_once(s)
    assert not sync.run_once().errors
    assert tracks(pc, title="Lost song")


def test_artist_photos_and_genius_answers_reach_the_owners_other_device(pc, tmp_path):
    """owner 2026-12-21: Genius refuses the Windows PC, the laptop has the photos and descriptions — they travel
    with the sync, both ways, the newer one wins; another user on the same hub gets none of it."""
    import os

    from hearth.db.models import HttpCache
    from hearth.library import artist_photos as ap

    from .test_artist_photos import jpeg

    lap = mk(tmp_path, "laptop")
    lap.cfg.artist_photos = True
    s_lap = connect(pc, lap)
    gpic = ap._source_paths(lap, "lxner", "genius")[0]
    gpic.write_bytes(ap.encode(jpeg(300, 300), 400))
    ap._source_paths(lap, "lxner", "genius")[1].touch()  # a wrong «nothing» from a refusal: the photo overrides it
    old = time.time() - 40 * 86_400
    (ap._dir(lap) / "lxner.user.webp").write_bytes(b"mine only")
    key = "https://genius.com/api/artists/1?text_format=html"
    with lap.db.session() as s:
        s.add(HttpCache(key=key, status=200, body='{"response": {"artist": {"id": 1}}}', fetched_at=now_ms()))
        s.add(HttpCache(key="https://api.deezer.com/x", status=200, body="{}", fetched_at=now_ms()))
        s.commit()
    s_lap.run_once()
    assert (ap._dir(pc) / "lxner.genius.webp").exists() and not (ap._dir(pc) / "lxner.user.webp").exists()
    with pc.db.session() as s:
        assert s.get(HttpCache, key) is not None and s.get(HttpCache, "https://api.deezer.com/x") is None

    win = mk(tmp_path, "win")
    win.cfg.artist_photos = True
    ap._source_paths(win, "lxner", "genius")[1].touch()
    os.utime(ap._dir(pc) / "lxner.genius.webp", (old, old))  # its age comes along: the monthly refresh counts it
    rep = connect(pc, win).run_once()
    assert rep.extras >= 2
    assert ap.existing(win, "Lxner").name == "lxner.genius.webp"
    assert abs(ap.existing(win, "Lxner").stat().st_mtime - old) < 2
    assert not ap._source_paths(win, "lxner", "genius")[1].exists()
    with win.db.session() as s:
        assert s.get(HttpCache, key).body.startswith('{"response"')

    other = mk(tmp_path, "other")
    other.cfg.artist_photos = True
    connect(pc, other, user_id=uuid7()).run_once()
    assert ap.sync_index(other) == {}
    with other.db.session() as s:
        assert s.get(HttpCache, key) is None


def test_cut_off_genius_still_answers_from_what_was_asked_before(app, monkeypatch):
    import httpx

    from hearth.db.models import HttpCache
    from hearth.metadata import genius
    from hearth.metadata.http import ApiClient

    url = "https://genius.com/api/search/artist?q=Lxner"
    with app.db.session() as s:
        s.add(HttpCache(key=url, status=200, body='{"response": {"sections": [{"hits": [{"result": {"id": 5, "name": "Lxner"}}]}]}}',
                        fetched_at=now_ms() - 90 * 86_400_000))  # older than the month: asked again, refused
        s.commit()
    monkeypatch.setattr(ApiClient, "get_json", lambda *a, **k: (_ for _ in ()).throw(httpx.ConnectError("refused")))
    try:
        g = genius.Genius(ApiClient(app.db, "t"))
        assert g._artists("Lxner", True) == [{"id": 5, "name": "Lxner"}]
        assert genius.status() is not None
        assert g._artists("Lxner", True) == [{"id": 5, "name": "Lxner"}]  # and while it is left alone
    finally:
        genius.reset()


def test_an_empty_or_missing_genius_answer_never_replaces_a_good_one(pc, tmp_path):
    """owner 2026-12-22: after the devices met, some descriptions on the PC broke — better old than broken."""
    from hearth.db.models import HttpCache
    from hearth.sync.server import genius_index, genius_put

    good = '{"response": {"artist": {"id": 1, "name": "A"}}}'
    empty = '{"response": {"sections": [{"hits": []}]}}'
    k1, k2, k3 = ("https://genius.com/api/artists/1", "https://genius.com/api/search/artist?q=A",
                  "https://genius.com/api/artists/2")
    with pc.db.session() as s:
        s.add(HttpCache(key=k1, status=200, body=good, fetched_at=1000))
        s.add(HttpCache(key=k2, status=200, body=empty, fetched_at=now_ms()))  # newer, but empty
        s.add(HttpCache(key=k3, status=404, body="", fetched_at=now_ms()))
        s.commit()
    assert set(genius_index(pc)) == {k1}  # the empty one is not offered to the other device
    n = genius_put(pc, [{"key": k1, "body": empty, "fetched_at": now_ms() - 10},
                        {"key": k2, "body": '{"response": {"sections": [{"hits": [{"result": {"id": 1}}]}]}}', "fetched_at": 5},
                        {"key": k3, "body": good, "fetched_at": 5}])
    assert n == 2
    with pc.db.session() as s:
        assert s.get(HttpCache, k1).body == good
        assert '"id": 1' in s.get(HttpCache, k2).body
        assert s.get(HttpCache, k3).status == 200


def test_a_live_empty_genius_answer_keeps_the_old_one(app, monkeypatch):
    import httpx

    from hearth.db.models import HttpCache
    from hearth.metadata import genius
    from hearth.metadata.http import ApiClient

    url = "https://genius.com/api/search/artist?q=Lxner"
    hits = '{"response": {"sections": [{"hits": [{"result": {"id": 5, "name": "Lxner"}}]}]}}'
    with app.db.session() as s:
        s.add(HttpCache(key=url, status=200, body=hits, fetched_at=now_ms() - 90 * 86_400_000))
        s.commit()
    monkeypatch.setattr(httpx.Client, "get", lambda self, u, **k: httpx.Response(
        200, text='{"response": {"sections": [{"hits": []}]}}', request=httpx.Request("GET", u)))
    try:
        assert genius.Genius(ApiClient(app.db, "t"))._artists("Lxner", True) == [{"id": 5, "name": "Lxner"}]
    finally:
        genius.reset()
    with app.db.session() as s:
        assert s.get(HttpCache, url).body == hits
