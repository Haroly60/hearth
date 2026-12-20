"""Own devices over TLS and the exchange with friends, over real sockets between Cores in one process."""

import io
import secrets
import socket
import threading
import time
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image
from sqlalchemy import select

from hearth import gifts, load
from hearth.config import Config
from hearth.context import App
from hearth.db.models import Album, File, Friend, FriendOffer, PeerToken, Playlist, SyncPeer, Track
from hearth.db.ops import now_ms
from hearth.friends import FriendService, Limiter, in_lan
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest
from hearth.ingest.scoring import AudioEvidence
from hearth.ingest.sources.friends import Friends
from hearth.library.covers import store_cover
from hearth.library.remove import remove_tracks
from hearth.library.scanner import scan
from hearth.sync import net
from hearth.sync.client import PairError, SyncClient, pair
from hearth.sync.service import SyncService

from .conftest import make_mp3


def free_port() -> int:
    with socket.socket() as sk:
        sk.bind(("127.0.0.1", 0))
        return sk.getsockname()[1]


@pytest.fixture
def core(tmp_path):
    made = []

    def mk(name: str, **cfg) -> SimpleNamespace:
        app = App(Config(data_dir=tmp_path / name, device_name=name, sync_host="127.0.0.1", sync_port=free_port(), **cfg))
        app.cfg.friends_battery_pause = False
        sync, fr = SyncService(app), FriendService(app)
        app.pairing.on_request = lambda r: app.pairing.answer(r.id, True)
        sync.refresh_listener()
        for _ in range(100):
            if sync.listening or sync._server is None:
                break
            time.sleep(0.05)
        made.append(sync)
        return SimpleNamespace(app=app, sync=sync, fr=fr, url=f"https://127.0.0.1:{app.cfg.sync_port}")

    yield mk
    for s in made:
        s.stop()


def befriend(a, b) -> None:
    """b types the code a shows"""
    code, _ = a.app.pairing.new(a.app.user_id, "friend")
    b.fr.pair(a.url, f"{code[:4]}-{code[4:].lower()}")
    a.fr.ping()
    b.fr.ping()


# ---------------------------------------------------------------- pairing

def test_pair_over_tls_needs_a_yes(core):
    hub, node = core("hub", role="hub"), core("node")
    with pytest.raises(httpx.HTTPError):  # nothing is served unencrypted
        httpx.get(hub.url.replace("https", "http") + "/sync/hello")
    hub.app.pairing.on_request = lambda r: hub.app.pairing.answer(r.id, False)
    old = node.app.user_id
    with pytest.raises(PairError, match="отказали"):
        pair(node.app, hub.url, hub.app.pairing.new(hub.app.user_id)[0])
    assert node.app.user_id == old
    asked = []
    hub.app.pairing.on_request = asked.append
    t = threading.Thread(target=pair, args=(node.app, hub.url, hub.app.pairing.new(hub.app.user_id)[0]))
    t.start()
    while not asked:
        time.sleep(0.02)
    time.sleep(0.3)
    with hub.app.db.session() as s:
        assert s.scalar(select(PeerToken)) is None  # the right code alone gives nothing
    assert [r.name for r in hub.app.pairing.waiting()] == ["node"]
    hub.app.pairing.answer(asked[0].id, True)
    t.join(10)
    assert node.app.user_id == hub.app.user_id
    with node.app.db.session() as s:
        pid = s.scalar(select(SyncPeer.device_id))
    assert not SyncClient(node.app, pid).run_once().errors


def test_code_burns_after_five_wrong_tries_and_is_for_one_kind(core):
    hub, node = core("hub", role="hub", friends_enabled=True), core("node", friends_enabled=True)
    code, _ = hub.app.pairing.new(hub.app.user_id, "friend")
    with pytest.raises(PairError):  # a friend's code never makes the device «own»
        pair(node.app, hub.url, code)
    for _ in range(4):
        with pytest.raises(PairError):
            node.fr.pair(hub.url, "AAAAAAAA")
    with pytest.raises(PairError):
        node.fr.pair(hub.url, code)


def test_man_in_the_middle_gets_nothing(core):
    """The joiner sees another certificate (someone relays the connection): the proof does not fit."""
    hub, node, evil = core("hub", role="hub"), core("node"), core("evil", role="hub")
    code, _ = hub.app.pairing.new(hub.app.user_id)
    real = net.pinned_client(hub.url, net.own_cert_pem(hub.app))
    with pytest.raises(PairError):
        pair(node.app, hub.url, code, http=real, cert=net.own_cert_pem(evil.app))
    # and a pinned client does not talk to another device at the same address
    with pytest.raises(httpx.ConnectError):
        net.pinned_client(evil.url, net.own_cert_pem(hub.app)).get("/sync/hello")


def test_device_paired_before_tls_moves_over_by_itself(core):
    hub, node = core("hub", role="hub"), core("node")
    old = secrets.token_urlsafe(32)
    with hub.app.db.session() as s:
        s.add(PeerToken(token_hash=net.token_hash(old), device_id=node.app.identity.device_id, user_id=hub.app.user_id,
                        name="node", created_at=now_ms(), acked_seq=7, last_seen_at=1, revoked=False))
    hid = hub.app.identity.device_id
    with node.app.db.session() as s:
        s.add(SyncPeer(device_id=hid, url=hub.url.replace("https", "http"), token=old, name="hub", pulled_seq=0, pushed_seq=0))
    node.sync.tick()
    assert node.sync.online[hid] is True
    with node.app.db.session() as s:
        p = s.get(SyncPeer, hid)
        assert p.cert and p.token != old and p.url == hub.url
    with hub.app.db.session() as s:  # the old token travelled unencrypted: it is over
        [row] = s.scalars(select(PeerToken))
        assert row.token_hash != net.token_hash(old) and row.acked_seq >= 7


def test_discovery_answers_only_known_devices(core):
    a, b = core("a", friends_enabled=True), core("b", friends_enabled=True)
    befriend(a, b)
    with b.app.db.session() as s:
        secret = net.token_hash(s.scalar(select(Friend.token)))
    port = a.app.cfg.sync_port
    assert net.discover(secret, port, to="127.0.0.1") == a.url
    assert net.discover(net.token_hash("stranger"), port, timeout=0.4, to="127.0.0.1") is None


# ---------------------------------------------------------------- exchange

def test_friend_takes_one_recording_and_sees_nothing_else(core, tmp_path):
    a, b = core("a", friends_enabled=True), core("b", friends_enabled=True)
    make_mp3(tmp_path / "m/a.mp3", "Song", "Art", "Alb", 300)
    scan(a.app, tmp_path / "m")
    with a.app.db.session() as s:
        a.app.writer(s).create(Playlist, id="p1", user_id=a.app.user_id, name="secret", created_at=1)
        dur, sha = s.execute(select(File.duration_ms, File.sha256_audio)).one()
    users = a.app.user_id, b.app.user_id
    befriend(a, b)
    assert (a.app.user_id, b.app.user_id) == users and users[0] != users[1]
    assert b.fr.search("Other", ["Art"], dur) == [] == b.fr.search("Song", ["Other"], dur)
    [(did, who, x)] = b.fr.search("song", ["ART"], dur)
    assert who == "a" and x["sha"] == sha and "path" not in str(x)
    f = b.fr.download(did, x["sha"], x["ext"], tmp_path / "got", 30)
    assert f.exists()
    ln = b.fr.links()[did]
    assert ln.http.post("/sync/pull", json={"since": 0}).status_code == 401  # a friend is not an own device
    assert ln.http.get("/friends/file/" + "0" * 64).status_code == 404
    with pytest.raises(RuntimeError):
        b.fr.download(did, x["sha"], "../../x", tmp_path / "got", 30)
    with a.app.db.session() as s:
        assert s.scalar(select(Friend.given)) == 1
    # and the other way round: the friendship is equal
    assert a.fr.online == {b.app.identity.device_id: True}
    # a track only heard from the «Поток» cache is not in the library: not given
    with a.app.db.session() as s:
        s.scalar(select(Track)).preview = True
    assert b.fr.search("Song", ["Art"], dur) == []


def test_off_means_neither_take_nor_give(core, tmp_path):
    a, b = core("a", friends_enabled=True), core("b", friends_enabled=True)
    make_mp3(tmp_path / "m/a.mp3", "Song", "Art", "Alb", 300)
    scan(a.app, tmp_path / "m")
    with a.app.db.session() as s:
        dur = s.scalar(select(File.duration_ms))
    befriend(a, b)
    b.app.cfg.friends_enabled = False
    assert b.fr.search("Song", ["Art"], dur) == [] and not Friends(b.app).available()
    b.app.cfg.friends_enabled = True
    a.fr.paused = "battery"
    assert b.fr.search("Song", ["Art"], dur) == []
    a.fr.paused = None
    a.app.cfg.friends_enabled = False
    a.sync.refresh_listener()  # the port closes too
    assert not a.sync.listening
    with pytest.raises(OSError):
        socket.create_connection(("127.0.0.1", a.app.cfg.sync_port), timeout=1)
    b.fr.ping()
    assert b.fr.online == {a.app.identity.device_id: False}
    # removed on one side: the other is told so, not just «offline»
    a.app.cfg.friends_enabled = True
    a.sync.refresh_listener()
    with a.app.db.session() as s:
        s.delete(s.scalar(select(Friend)))
    time.sleep(0.5)
    b.fr.ping()
    assert b.fr.status()["friends"][0]["denied"] is True


@pytest.mark.parametrize(("sim", "extra", "taken"), [(0.95, {}, True), (0.3, {}, False), (None, {}, False),
                                                      (0.95, {"sensitive": True}, False)])
def test_ingest_takes_from_a_friend_only_a_proved_recording(core, tmp_path, monkeypatch, sim, extra, taken):
    a, b = core("a", friends_enabled=True), core("b", friends_enabled=True)
    make_mp3(tmp_path / "m/a.mp3", "Song", "Art", "Alb", 300)
    scan(a.app, tmp_path / "m")
    with a.app.db.session() as s:
        f = s.scalar(select(File))
        f.bitrate, dur = 320_000, f.duration_ms
    befriend(a, b)
    ing = Ingest(b.app, sources=[Friends(b.app)])
    monkeypatch.setattr(ing, "evidence", lambda canon, path: AudioEvidence(fingerprint_sim=sim, duration_ms=dur))
    canon = Canon("Song", ["Art"], duration_ms=dur, preview="http://x/p.mp3", deezer_id="1", extra=extra)
    out = ing._from_friend(canon, tmp_path / "w", "") if ing._friend_ok(canon) else None
    assert (out is not None) is taken
    assert (tmp_path / "w/0").exists() is taken


# ---------------------------------------------------------------- «Отправить другу»

def _tracks(c):
    with c.app.db.session() as s:
        return [(t.title, t.artists_json, t.track_no, a.title, a.artists_json, bool(a.cover_file_hash), (c.app.cfg.lib_root / f.path_rel).exists())
                for t, a, f in s.execute(select(Track, Album, File).join(Album, Album.id == Track.album_id)
                                         .join(File, File.sha256_audio == Track.file_hash).where(Track.deleted.is_(False)).order_by(Track.track_no))]


def _ids(c):
    with c.app.db.session() as s:
        return list(s.scalars(select(Track.id).where(Track.deleted.is_(False)).order_by(Track.track_no)))


@pytest.fixture
def gift(core, tmp_path, monkeypatch):
    monkeypatch.setattr("hearth.metadata.matcher.Matcher.enrich", lambda self, tid: None)
    a, b = core("a", friends_enabled=True), core("b", friends_enabled=True)
    for i in (1, 2):
        make_mp3(tmp_path / f"m/{i}.mp3", f"Song {i}", "Art", "Alb", 300 + 100 * i, track=i)
    scan(a.app, tmp_path / "m")
    buf = io.BytesIO()
    Image.new("RGB", (40, 40), "red").save(buf, "PNG")
    with a.app.db.session() as s:
        w = a.app.writer(s)
        al = s.scalar(select(Album))
        w.update(al, cover_file_hash=store_cover(s, w, a.app.cfg.covers_dir, buf.getvalue(), "user").hash)
    befriend(a, b)
    return a, b, b.app.identity.device_id


def test_gift_waits_for_a_yes_and_arrives_whole(gift):
    a, b, did = gift
    assert gifts.send(a.fr, did, _ids(a)) == 2 == gifts.send(a.fr, did, _ids(a))
    [o] = gifts.offers(b.app)  # sent twice = one parcel
    assert (o["from"], o["status"], o["total"]) == ("a", "waiting", 2) and _tracks(b) == []
    with b.app.db.session() as s:
        s.get(FriendOffer, o["id"]).status = "loading"
    gifts.take(b.fr, o["id"])
    assert _tracks(b) == _tracks(a) and _tracks(b)[0][5:] == (True, True)
    assert gifts.offers(b.app)[0]["status"] == "done"
    assert gifts.answer(b.fr, o["id"], False) and gifts.offers(b.app) == []
    # deleted, then sent again: the track comes back with its file, what is still there is not doubled
    with b.app.db.session() as s:
        remove_tracks(s, b.app, _ids(b)[:1])
    gifts.send(a.fr, did, _ids(a))
    assert gifts.answer(b.fr, gifts.offers(b.app)[0]["id"], True)
    for _ in range(100):
        if gifts.offers(b.app)[0]["status"] != "loading":
            break
        time.sleep(0.05)
    assert gifts.offers(b.app)[0]["status"] == "done" and _tracks(b) == _tracks(a)


def test_gift_refused_failed_and_limits(gift, tmp_path):
    a, b, did = gift
    gifts.send(a.fr, did, _ids(a)[:1])
    assert gifts.answer(b.fr, gifts.offers(b.app)[0]["id"], False)
    assert gifts.offers(b.app) == [] == _tracks(b)
    # another version of the same song under the same name is not overwritten
    make_mp3(tmp_path / "v/x.mp3", "Song 1", "Art", "Alb", 900)
    scan(b.app, tmp_path / "v")
    [f] = [p for p in b.app.cfg.lib_root.rglob("*.mp3")]
    before = f.read_bytes()
    gifts.send(a.fr, did, _ids(a))
    with a.app.db.session() as s:  # one file vanished meanwhile
        x = s.scalar(select(File).join(Track, Track.file_hash == File.sha256_audio).where(Track.track_no == 2))
        (a.app.cfg.lib_root / x.path_rel).rename(tmp_path / "away.mp3")
        back = a.app.cfg.lib_root / x.path_rel
    with b.app.db.session() as s:
        o = s.scalar(select(FriendOffer))
        o.status, oid = "loading", o.id
    gifts.take(b.fr, oid)
    assert [(o["status"], o["done"]) for o in gifts.offers(b.app)] == [("failed", 1)]
    assert f.read_bytes() == before and len(_tracks(b)) == 2
    (tmp_path / "away.mp3").rename(back)
    with b.app.db.session() as s:
        s.get(FriendOffer, oid).status = "loading"
    gifts.take(b.fr, oid)  # «Повторить»
    assert gifts.offers(b.app)[0]["status"] == "done" and len(_tracks(b)) == 3
    b.app.cfg.friends_enabled = False
    with pytest.raises(gifts.SendError, match="выключен"):
        gifts.send(a.fr, did, _ids(a))
    ln = b.fr.links()[a.app.identity.device_id]
    bad = {"sha": "../x", "ext": "mp3", "size": 1, "title": "t", "artists": ["a"], "duration_ms": 1}
    assert ln.http.post("/friends/offer", json={"tracks": [bad]}).status_code == 422
    assert ln.http.get("/friends/cover/" + "0" * 64).status_code == 404
    assert httpx.post(a.url + "/friends/offer", json={"tracks": []}, verify=False).status_code == 401


# ---------------------------------------------------------------- load

def test_load_pause_is_steady():
    s = load.Sustained(hold=30)
    assert [s.step(95, 80, t) for t in (0, 10, 29, 31)] == [False, False, False, True]
    assert s.step(75, 80, 40) and s.step(75, 80, 90)  # just below the limit: still paused
    assert [s.step(20, 80, t) for t in (100, 120, 131)] == [True, True, False]
    s.step(95, 80, 200)
    s.step(10, 80, 210)
    assert s.step(95, 80, 235) is False  # a break starts the count again


def test_battery_and_cpu_pause(app, monkeypatch, tmp_path):
    fr = FriendService(app)
    fr._cpu = SimpleNamespace(pct=lambda: 0)  # not this computer's: a busy one started the count at the real time
    monkeypatch.setattr(load, "on_battery", lambda: True)
    fr.check_load()
    assert fr.paused == "battery" and not fr.active
    app.cfg.friends_battery_pause = False
    fr.check_load()
    assert fr.paused is None
    fr._cpu = SimpleNamespace(pct=lambda: 99)
    for t in (1000, 1031):
        fr.check_load(now=t)
    assert fr.paused is None  # the CPU limit is off by default
    app.cfg.friends_cpu_pause = True
    fr.check_load(now=1032)
    assert fr.paused == "cpu"
    for name, scope in (("mouse", "Device"), ("BAT0", "System")):
        d = tmp_path / "ps" / name
        d.mkdir(parents=True)
        for k, v in {"type": "Battery", "scope": scope, "status": "Discharging"}.items():
            (d / k).write_text(v)
        assert load._linux_battery(tmp_path / "ps") is (name == "BAT0")


def test_upload_limit():
    lim, t0 = Limiter(), time.monotonic()
    for _ in range(4):
        lim.wait(100 << 10, 1000)
    assert 0.25 < time.monotonic() - t0 < 0.6
    assert in_lan("192.168.1.5") and not in_lan("100.101.1.1") and not in_lan("8.8.8.8")


def test_norm_url():
    for x in ("192.168.1.5", "http://192.168.1.5:47801/", " 192.168.1.5:47801 "):
        assert net.norm_url(x, 47801) == "https://192.168.1.5:47801"
