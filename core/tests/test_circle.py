"""A wave «by» somebody is about their circle, not about what the user loves (owner 2026-12-23, by Clonnex)."""

import pytest

from hearth.db.ids import uuid7
from hearth.db.models import PlayEvent, Track
from hearth.db.ops import now_ms
from hearth.recs import engine, feats
from hearth.recs import graph as G

SEED = {"kind": "artist", "name": "Own"}
PARTNERS = ["P1", "P2", "P3", "P4", "P5", "P6"]


@pytest.fixture
def ids(app):
    """4 songs of the artist, 1–2 finds of each partner (another genre tag), 30 loved songs always played next to them."""
    out = {}
    with app.db.session() as s:
        w = app.writer(s)
        def add(a, k, genre, preview):
            w.create(Track, id=(i := uuid7()), user_id=app.user_id, title=f"{a} {k}", artists_json=[a], genre=genre, preview=preview,
                     duration_ms=120_000, file_hash=f"{a}{k}")
            out[f"{a} {k}"] = i
        for k in range(4):
            add("Own", k, "rap", False)
        for p in PARTNERS:
            add(p, 0, "rock", True)
            add(p, 1, "rock", True)
        for k in range(30):
            add("Loved", k, "rap", False)
        for k in range(20):
            for n, a in enumerate(("Own", "Loved")):
                w.create(PlayEvent, id=uuid7(), user_id=app.user_id, track_id=out[f"{a} {k % 4}"], started_at=now_ms() - 40 * 86_400_000 + (2 * k + n) * 130_000,
                         listened_ms=120_000, duration_ms=120_000, end_reason="finished", source="library", device_id=app.identity.device_id)
    rec = {"id": 1, "name": "Own", "at": now_ms(), "n": feats.OWN, "genre": "Rap/Hip Hop", "tracks": [], "kin": [],
           "with": {p.lower(): [1, 10 + i, p] for i, p in enumerate(PARTNERS)}}
    feats._save(app, {"own": rec})
    G._save(app, {"artists": {"own": {"id": 1, "genre": None, "related": [], "at": now_ms()}}, "extra": {}})
    return out


def play(app, ids, novelty, n=12, must=False, k=0):
    names = {v: key.split()[0] for key, v in ids.items()}
    done: list[str] = []
    for step in range(n):
        sess = engine.FlowSession(novelty=novelty, seed=SEED, exclude=done, recent=done[-10:], must=must,
                                  feedback=[{"track_id": t, "event": "finish"} for t in done])
        got = engine.flow_batch(app, sess, 1, seed=100 * k + step)
        if not got:
            break
        done += got
    return [names[t] for t in done], sess


@pytest.fixture(autouse=True)
def sounds(monkeypatch):
    """The artist's sound: Same… are alike, the others are not; everything is measured."""
    import numpy as np

    from hearth.recs import mood
    from hearth.recs.sound import Sound

    def init(self, app, tracks):
        rows = [r.id for r in mood._rows(app)]
        with app.db.session() as s:
            names = {t.id: t.artists_json[0] for t in s.query(Track)}
            rows = rows or list(names)
        self.row = {t: i for i, t in enumerate(rows)}
        self.mood = np.full((len(rows), 4), np.nan)
        self.x = self.kin = np.array([[1, 0] if names[t].startswith(("Own", "Same")) else [0, 1] if names[t] == "Kin" else [-0.6, 0.8] for t in rows], np.float32)

    monkeypatch.setattr(Sound, "__init__", init)


def test_the_circle_and_not_the_loved_ones(app, ids):
    assert G.build(app, engine.load_taste(app.db.session().__enter__(), app.user_id)).sim("own", "loved") > 0.3  # by habit
    for k in range(4):
        got, _ = play(app, ids, 0.3, k=k)
        assert "Loved" not in got and got[0] == "Own"
        for i, a in enumerate(got):
            assert a == "Own" or a not in got[max(0, i - 7):i]
        assert len(set(got)) >= 6


def test_it_waits_for_finds_and_goes_outside_only_when_the_music_would_stop(app, ids):
    with app.db.session() as s:
        for t in s.query(Track).filter(Track.preview.is_(True)):
            app.writer(s).update(t, deleted=True)
    got, sess = play(app, ids, 0.3)
    assert got == ["Own", "Own"] and sess.waiting  # not all of theirs at once
    got, sess = play(app, ids, 0.3, must=True)
    assert got[:4] == ["Own"] * 4 and got[4] == "Loved" and "P1" not in got  # theirs first, then anything
    # the same at «100 % знакомое»: four songs do not make a wave
    got, _ = play(app, ids, 0.0, must=True)
    assert "Own" in got and "Loved" in got


def test_what_another_wave_queued_does_not_come_first(app, monkeypatch):
    from hearth.db.models import IngestItem
    from hearth.ingest.canon import Canon
    from hearth.ingest.pipeline import new_item

    def queue(dz, **kw):
        new_item(app, f"q{dz}", origin="flow", canon=Canon(title=f"q{dz}", artists=["A"], duration_ms=1000, deezer_id=str(dz), source="deezer"), **kw)

    queue(1)
    queue(2)
    queue(3, asked_at=now_ms())  # somebody waits for it
    pool = [{"deezer_id": d, "title": f"q{d}", "artist": "A", "duration_ms": 1000} for d in (2, 4)]
    monkeypatch.setattr(engine, "centre_candidates", lambda *a, **kw: pool)
    engine.fill_buffer(app, centre={"a": 1.0}, seeded=True)
    with app.db.session() as s:
        assert {i.query[:2] for i in s.query(IngestItem)} >= {"q2", "q3"} and "q1" not in {i.query for i in s.query(IngestItem)}
        assert {(i.canon_json or {})["deezer_id"] for i in s.query(IngestItem)} == {"2", "3", "4"}


def more(app, ids, artist, titles, genre="rap", preview=False):
    with app.db.session() as s:
        for k, x in enumerate(titles):
            app.writer(s).create(Track, id=(i := uuid7()), user_id=app.user_id, title=x, artists_json=[artist], genre=genre, preview=preview,
                                 duration_ms=120_000, file_hash=f"{artist}{k}")
            ids[f"{artist.replace(' ', '_')} {k}"] = i


def names_of(app, ids, said, seeds=6, n=5, novelty=0.0):
    names = {v: k.split()[0] for k, v in ids.items()}
    done = [ids[t] for t, _ in said]
    out = set()
    for k in range(seeds):
        sess = engine.FlowSession(novelty=novelty, seed=SEED, exclude=done, recent=done[-10:], feedback=[{"track_id": ids[t], "event": e} for t, e in said])
        out |= {names[t] for t in engine.flow_batch(app, sess, n, seed=k)}
    return out, sess


def test_skips_do_not_take_the_wave_elsewhere(app, ids):
    """By Платина: two skips of theirs, and Lxner, drowsyy, 44neverluv came — the common rules had taken over."""
    for a in ("Same1", "Same2", "Same3", "Same4", "Same5"):
        more(app, ids, a, ["Мысль", "Дым", "Рыба"])
    said = [("Own 0", "skip"), ("Own 1", "skip")]
    got, sess = names_of(app, ids, said)
    assert got <= {"Same1", "Same2", "Same3", "Same4", "Same5", *PARTNERS}  # neither theirs nor the loved ones
    assert sess.gone == {"own"} and "own" in sess.centre  # still looked up around them, without new songs of theirs
    got, _ = names_of(app, ids, [*said, ("Same1 0", "skip"), ("Same2 0", "skip"), ("Same3 0", "skip")], n=2)
    assert got <= {"Same4", "Same5", *PARTNERS}
    # one skip is about the song; and so are two with one played through between them
    for said in ([("Own 0", "skip")], [("Own 0", "skip"), ("Own 1", "finish"), ("Own 2", "skip")]):
        assert not names_of(app, ids, said, seeds=1)[1].gone


def test_same_genre_is_not_enough_and_songs_together_are(app, ids):
    with app.db.session() as s:  # in Russian
        for k, x in enumerate(("Мысль", "Дым", "Рыба", "Вы")):
            app.writer(s).update(s.get(Track, ids[f"Own {k}"]), title=x)
    more(app, ids, "Same uk", ["Їжа", "Мрії", "Кіт"])
    more(app, ids, "Same ru", ["Мышь", "Вы", "Ты"])
    got, _ = names_of(app, ids, [("Own 0", "finish")], n=6, novelty=0.5)
    assert "Loved" not in got and "Same_uk" not in got  # another sound; another language
    assert "Same_ru" in got and got & set(PARTNERS)  # a partner may have another genre and sound


def test_language_by_the_lyrics():
    from hearth.recs import lang

    assert lang.of_text("[00:01.00] Мы были так близко, но ты ушёл, и всё вокруг пустое, как этот вечер без тебя") == "ru"
    assert lang.of_text("[00:01.00] Я йду додому, і нічого більше немає, тільки її очі, що світять мені крізь темряву") == "uk"
    assert lang.of_text("[00:01.00] I have been waiting for so long and nothing ever comes back to me, not even you") == "lat"
    assert lang.of_text("Мокрый Асфальт", title=True) == "ru"
    assert lang.of_text("Кажан", title=True) is None


def test_the_share_of_finds_follows_what_the_library_has():
    # owner 2026-12-24: «сколько процентов мне выставить, чтобы поток был качественный?» — nobody should have to ask
    from hearth.recs.circle import share

    assert share(0.0, 40, [5] * 8) == 0.0 and share(0.3, 40, [5] * 8) == 0.3  # enough: the slider as it is
    assert share(0.0, 2, []) == share(0.3, 2, []) == 0.8  # one rare artist: mostly finds, not only
    assert 0.2 <= share(0.0, 30, [4, 2, 1, 1]) <= 0.6
    assert share(1.0, 2, []) == 1.0  # the user asks for more: as they say


def test_a_small_scene_at_only_familiar_gets_its_finds(app, ids):
    got, sess = play(app, ids, 0.0, n=10)
    assert sess.share >= 0.2 and "Loved" not in got and set(got) & set(PARTNERS)


def test_the_slider_moved_back_is_kept_to(app, ids):
    """Owner 2026-12-24: the app moves it, the user may put it back: «even if there is nothing alike, let it be so»."""
    got, sess = play(app, ids, 0.0, n=1)
    assert sess.share >= 0.2  # what the app moves the slider to
    names = {v: k.split()[0] for k, v in ids.items()}
    done: list[str] = []
    for step in range(12):
        sess = engine.FlowSession(novelty=0.0, seed=SEED, exclude=done, recent=done[-10:], held=True)
        got = engine.flow_batch(app, sess, 1, seed=step)
        assert got and sess.share == 0.0
        done += got
    assert {names[t] for t in done} == {"Own", "Loved"}  # not one find, and no silence


def test_a_guest_of_another_language_does_not_take_the_wave_over(app, ids):
    """bbno$ is here only on a song by GONE.Fludd: the wave by him was one by GONE.Fludd (owner 2026-12-24)."""
    more(app, ids, "Host", [f"Мысль {k}" for k in range(12)])
    with app.db.session() as s:
        app.writer(s).create(Track, id=(i := uuid7()), user_id=app.user_id, title="Kick", artists_json=["Host", "Guest"], genre="rap",
                             duration_ms=120_000, file_hash="joint")
        ids["Joint 0"] = i
    songs = [{"title": f"english {k}", "artist": {"name": "Guest"}} for k in range(6)]
    feats._save(app, {"guest": {"id": 2, "name": "Guest", "at": now_ms(), "n": feats.OWN, "genre": "Pop", "tracks": songs, "kin": [],
                                "with": {"host": [1, 9, "Host"]}}})
    seed = {"kind": "artist", "name": "Guest"}
    sess = engine.FlowSession(novelty=0.3, seed=seed)
    first = engine.flow_batch(app, sess, 1, seed=1)
    assert first == [ids["Joint 0"]] and sess.bare and sess.centre == {"guest": 1.0}  # looked up around them, not around the host
    more(app, ids, "Guest", [f"english song {k}" for k in range(8)], preview=True)
    names = {v: k.split()[0] for k, v in ids.items()}
    done = list(first)
    for step in range(10):
        sess = engine.FlowSession(novelty=0.3, seed=seed, exclude=done, recent=done[-10:], must=False)
        done += engine.flow_batch(app, sess, 1, seed=step)
    assert not sess.bare and sum(names[t] == "Host" for t in done) <= 1
    assert sum(names[t] == "Guest" for t in done) == 2 and sess.waiting  # two in a row, then a partner of theirs is waited for, not the host


def test_language_by_the_titles():
    from hearth.recs.lang import by_titles, foreign

    assert by_titles(["a", "b"]) is None and by_titles(list("abcde")) == {"lat": 1.0}
    assert by_titles(["Мысль", "Дым", "x", "y", "z"]) == {"ru": 1.0} and by_titles(["Мрії", "Їжа", "x", "y", "z"]) == {"uk": 1.0}
    assert foreign({"lat": 1.0}, {"ru": 1.0}) and not foreign({"uk": 1.0}, {"ru": 1.0}) and not foreign(None, {"ru": 1.0})


def test_a_namesakes_page_is_not_followed(app, ids):
    """BossBoy: here on one Ukrainian song by Host; Deezer's page of that name has English songs of a namesake (owner 2026-12-24)."""
    more(app, ids, "Host", ["Їжа", "Мрії", "Кіт", "Річ"])
    more(app, ids, "Guest", ["Hilton"], preview=True)  # fetched before it was known
    with app.db.session() as s:
        app.writer(s).create(Track, id=(i := uuid7()), user_id=app.user_id, title="Їжак", artists_json=["Host", "Guest"], genre="rap", duration_ms=120_000, file_hash="joint")
        ids["Joint 0"] = i
    page = [{"title": f"english {k}", "artist": {"name": "Guest"}} for k in range(6)]
    rec = {"id": 2, "name": "Guest", "at": now_ms(), "n": feats.OWN, "genre": "Pop", "tracks": page, "kin": [], "with": {}}
    feats._save(app, {"guest": rec})
    names = {v: k.split()[0] for k, v in ids.items()}
    seed = {"kind": "artist", "name": "Guest"}
    sess = engine.FlowSession(novelty=0.3, seed=seed)
    got = engine.flow_batch(app, sess, 3, seed=1)
    assert got[0] == ids["Joint 0"] and sess.instead == {"Host"} and set(sess.centre) == {"host"} and not sess.bare
    assert "Guest" not in {names[t] for t in got}
    feats._save(app, {"guest": {**rec, "kin": [["yung", 5, 0.9, "Pop"]]}})  # Deezer knows whom they belong with: it is them
    assert engine.seed_own(app, engine.load_taste(app.db.session().__enter__(), app.user_id), seed) == {"guest"}


def test_a_guest_does_not_repeat_either(app, ids):
    for a in ("Kin1", "Kin2", "Kin3", "Kin4"):
        more(app, ids, a, ["x"])
    with app.db.session() as s:
        for a in ("Kin1", "Kin2", "Kin3", "Kin4"):
            app.writer(s).update(s.get(Track, ids[f"{a} 0"]), artists_json=[a, "Everywhere"])
    for k in range(12):
        more(app, ids, f"Other{k}", ["y"])
    done = []
    for k in range(10):
        done += engine.flow_batch(app, engine.FlowSession(novelty=0.0, seed=SEED, exclude=done, recent=done[-10:], held=True), 1, seed=k)
    names = {v: k.split()[0] for k, v in ids.items()}
    at = [k for k, t in enumerate(done) if names[t].startswith("Kin")]
    assert all(b - a >= 8 for a, b in zip(at, at[1:], strict=False)), at


def test_a_partner_read_again_keeps_whom_they_are_related_to(app, monkeypatch):
    feats._save(app, {"guest": {"id": 2, "name": "Guest", "at": 0, "n": 0, "genre": None, "tracks": [], "kin": [], "with": {}}})
    monkeypatch.setattr(feats, "read_artist", lambda g, aid, name, n: {"id": aid, "name": name, "at": now_ms(), "n": n, "genre": None, "tracks": [],
                                                                       "with": {"guest": [1, 2, "Guest"]} if name == "Host" else {}})
    monkeypatch.setattr(feats, "_kin", lambda *a: [])
    feats.update(app, None, {"host": (1, "Host")})
    assert feats.load(app)["guest"]["kin"] == [] and feats.load(app)["guest"]["n"] == feats.PARTNER
