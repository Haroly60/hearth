"""2026-12-05 (6): a Cyrillic album is one album, not one per track; copies left by the bug merge; a single that
later came out on an album is not shown apart; an instrumental («Минус») is not the song; «Волна по новинкам»."""


from sqlalchemy import select

from hearth.db.models import Album, Track
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import Ingest
from hearth.ingest.scoring import score
from hearth.ingest.sources.base import AudioCandidate
from hearth.library.dedup import merge_same_albums
from hearth.library.scanner import find_or_create_album
from hearth.recs import engine, newwave
from hearth.textio import write_json

from .conftest import make_mp3


def _import(app, tmp_path, title, album, freq, artist="GONE.Fludd", deezer_id=None):
    ing = Ingest(app, sources=[])
    canon = Canon(title=title, artists=[artist], duration_ms=3000, album=album, source="deezer",
                  deezer_id=str(deezer_id) if deezer_id else None)
    return ing.import_file(make_mp3(tmp_path / f"{freq}.mp3", title, artist, freq=freq), canon, 0.9)


def test_cyrillic_album_is_found_again(app, tmp_path):
    for i, title in enumerate(["Надежда", "FATHER", "Мурманск"]):
        _import(app, tmp_path, title, "Любовь и Ракеты, Ч.1", 300 + 40 * i)
    with app.db.session() as s:
        albums = s.scalars(select(Album).where(Album.deleted.is_(False))).all()
        assert [a.title for a in albums] == ["Любовь и Ракеты, Ч.1"]


def test_copies_merge_into_the_oldest(app, tmp_path):
    ids = [_import(app, tmp_path, t, "Ракеты", 300 + 40 * i) for i, t in enumerate(["а", "б", "в"])]
    with app.db.session() as s:  # make the bug's copies by hand: each track its own «РАКЕТЫ»
        w = app.writer(s)
        for tid in ids[1:]:
            a = w.create(Album, id=f"z{tid}", user_id=app.user_id, title="РАКЕТЫ", artists_json=["GONE.Fludd"])
            w.update(s.get(Track, tid), album_id=a.id)
    assert merge_same_albums(app) == 2
    assert merge_same_albums(app) == 0
    with app.db.session() as s:
        alive = s.scalars(select(Album).where(Album.deleted.is_(False))).all()
        assert len(alive) == 1
        assert {s.get(Track, t).album_id for t in ids} == {alive[0].id}


def test_find_or_create_ignores_case(app):
    with app.db.session() as s:
        w = app.writer(s)
        a = find_or_create_album(s, w, app.user_id, "Любовь и Ракеты", ["GONE.Fludd"], None)
        b = find_or_create_album(s, w, app.user_id, "любовь и ракеты", ["gone.fludd"], None)
        assert a.id == b.id


def test_single_on_a_later_album_is_absorbed(app, tmp_path):
    from hearth.api.library import _absorbed_singles

    _import(app, tmp_path, "КОД ГИАС", "КОД ГИАС", 300)
    for i, t in enumerate(["КОД ГИАС", "Надежда"]):
        _import(app, tmp_path, t, "Любовь и Ракеты, Ч.1", 500 + 40 * i)
    with app.db.session() as s:
        counts = {}
        for t in s.scalars(select(Track).where(Track.deleted.is_(False))):
            counts[t.album_id] = counts.get(t.album_id, 0) + 1
        albums = {a.title: a.id for a in s.scalars(select(Album))}
        got = _absorbed_singles(s, app.user_id, counts)
    assert got == {albums["КОД ГИАС"]: albums["Любовь и Ракеты, Ч.1"]}


def test_instrumental_is_not_the_song():
    c = Canon(title="КОД ГИАС", artists=["GONE.Fludd"], duration_ms=124000, source="deezer")
    minus = score(c, AudioCandidate(source="hitparad", id="1", title="Код гиас (Минус)", artists=["GONE.Fludd"],
                                    duration_ms=124000))
    song = score(c, AudioCandidate(source="hitparad", id="2", title="КОД ГИАС", artists=["GONE.Fludd"],
                                   duration_ms=124000))
    assert minus.value < 0.5 < song.value


def test_new_releases_wave(app, tmp_path, monkeypatch):
    # three releases; the wave plays only their tracks and never two of one release in a row
    rel = {1: ["a1", "a2", "a3"], 2: ["b1", "b2"], 3: ["c1"]}
    dz = 100
    tracks = {}
    for r, titles in rel.items():
        for t in titles:
            dz += 1
            _import(app, tmp_path, t, f"R{r}", 200 + dz, artist=f"art{r}", deezer_id=dz)
            tracks[dz] = {"release": r, "date": f"2026-11-0{r}", "title": t, "artist": f"art{r}", "album": f"R{r}",
                          "duration_ms": 3000, "explicit": None, "preview": None, "isrc": None, "score": 0}
    _import(app, tmp_path, "old", "Old", 900, artist="art1", deezer_id=999)  # not a new release
    write_json(app.cfg.data_dir / "reports" / "new_releases.json", {"at": 0, "items": []})
    monkeypatch.setattr(newwave, "release_tracks", lambda app: tracks)
    with app.db.session() as s:
        by_dz = {t.deezer_id: t.id for t in s.scalars(select(Track))}
    sess = engine.FlowSession(0.3, False, [], [], {"kind": "new", "name": "новинки"}, [])
    ids = engine.flow_batch(app, sess, 6, seed=1)
    assert len(ids) == 6 and by_dz[999] not in ids
    rels = [tracks[next(k for k, v in by_dz.items() if v == i)]["release"] for i in ids]
    assert all(a != b for a, b in zip(rels, rels[1:], strict=False))
    assert engine.only_key({"kind": "new"}) == newwave.NEW


def test_album_page_prefers_the_library_copy(app, tmp_path):
    """Heard via «Слушать целиком» (a cached copy), then added from another source: the album shows it as added."""
    from hearth.api.listen import _library_index

    cached = _import(app, tmp_path, "КОД ГИАС", "Любовь и Ракеты, Ч.1", 300, deezer_id=777)
    with app.db.session() as s:
        app.writer(s).update(s.get(Track, cached), preview=True)
    lib = _import(app, tmp_path, "КОД ГИАС", "Любовь и Ракеты, Ч.1", 340, deezer_id=777)
    assert lib != cached
    with app.db.session() as s:
        by_dz, _ = _library_index(s, app.user_id)
    assert by_dz[777] == lib


def test_soundcloud_feat_dropped_and_reuploads():
    """SoundCloud: the artist's own upload without the feat, a bare-title re-upload — into the band the
    fingerprint decides; someone else's song of the same name stays out."""
    from hearth.ingest.scoring import AUTO, REVIEW
    from hearth.ingest.sources.soundcloud import SoundCloud

    c = Canon(title="ДИНАСТИЯ", artists=["Villian", "madk1d"], duration_ms=150000, source="deezer")
    def val(title, uploader, secs):
        return score(c, SoundCloud._parse({"id": 1, "title": title, "uploader": uploader, "duration": secs}, c)).value
    assert REVIEW <= val("ДИНАСТИЯ", "VILLIAN", 150.5) < AUTO
    assert REVIEW <= val("ДИНАСТИЯ", "0:0:61525619", 150.5) < AUTO
    assert val("ДИНАСТИЯ", "someone", 170) < REVIEW
    assert val("someone - ДИНАСТИЯ", "someone", 150.5) < REVIEW


def test_discography_adds_albums_missing_from_the_artist_list(app, monkeypatch):
    """Owner 2026-12-05: Pharaoh «10:13» is not in Deezer's /artist/…/albums; the album search finds it."""
    from hearth.api import listen as L

    pages = {
        "/artist/7/albums": {"data": [{"id": 1, "title": "Old", "record_type": "album", "release_date": "2016-01-01",
                                       "artist": {"id": 7, "name": "P"}}]},
        "/search/album": {"data": [{"id": 2, "title": "10:13", "record_type": "album", "artist": {"id": 7, "name": "P"}},
                                   {"id": 3, "title": "Other", "record_type": "album", "artist": {"id": 8, "name": "P"}},
                                   {"id": 4, "title": "Old", "record_type": "album", "artist": {"id": 7, "name": "P"}}]},
        "/album/2": {"id": 2, "release_date": "2025-04-25", "nb_tracks": 20, "record_type": "album"},
    }

    class Api:
        def get_json(self, url, params=None, **_):
            return next((v for k, v in pages.items() if url.endswith(k)), None)

    monkeypatch.setattr(L, "_artist_id", lambda app, api, name: 7)
    out = L.releases_of(app, "P", owned=set(), api=Api())
    assert [(c["title"], c["release_date"]) for c in out] == [("10:13", "2025-04-25"), ("Old", "2016-01-01")]


def test_album_over_25_tracks_is_read_whole():
    """dekma «MASS EXTERMINATION»: /album/{id} says nb_tracks 32 but embeds 25; the rest is in /album/{id}/tracks."""
    from hearth.metadata.sources import dz_album_tracks

    rows = [{"id": i, "title": f"t{i}"} for i in range(32)]
    asked = []

    class Api:
        def get_json(self, url, params=None, **_):
            asked.append(params["index"])
            return {"data": rows[params["index"]:params["index"] + 20], "total": 32}  # pages smaller than asked

    album = {"id": 1, "nb_tracks": 32, "tracks": {"data": rows[:25]}}
    assert [t["id"] for t in dz_album_tracks(Api(), album)] == list(range(32))
    assert asked == [0, 20]
    asked.clear()
    small = {"id": 2, "nb_tracks": 12, "tracks": {"data": rows[:12]}}
    assert len(dz_album_tracks(Api(), small)) == 12 and asked == []  # no extra request when nothing is cut


def test_album_sees_the_song_taken_from_its_single(app, tmp_path, monkeypatch):
    """drowsyy «Май» (owner 2026-12-21): in the library from the single (another Deezer id); the album's tracklist
    has no ISRC, so the track itself is asked — same ISRC, same recording: «в библиотеке»."""
    from hearth.api import listen

    _import(app, tmp_path, "Май", "Паранойя", 300, artist="drowsyy", deezer_id=3390550861)
    with app.db.session() as s:
        t = s.scalars(select(Track)).one()
        app.writer(s).update(t, isrc="UKEX32107388")
        s.commit()

    class Api:
        def get_json(self, url, params=None, **_):
            if url.endswith("/album/765412641"):
                return {"id": 765412641, "title": "Паранойя", "nb_tracks": 1, "artist": {"name": "drowsyy"},
                        "tracks": {"data": [{"id": 3393527831, "title": "Май", "duration": 149, "artist": {"name": "drowsyy"}}]}}
            if url.endswith("/track/3393527831"):
                return {"id": 3393527831, "isrc": "UKEX32107388"}
            return {}
    monkeypatch.setattr(listen, "_api", lambda app: Api())
    with app.db.session() as s:
        r = listen.album(765412641, app=app, s=s)
    assert r["in_library_count"] == 1
