from hearth.db.models import Album, Track
from hearth.library import regroup
from hearth.library.scanner import scan
from hearth.metadata.http import ApiClient

from .conftest import make_mp3


def test_singles_are_gathered_into_their_album(app, tmp_path, monkeypatch):
    # three songs imported as three singles; Deezer says two of them are on the album "LP"
    for i, t in enumerate(("One", "Two", "Solo")):
        make_mp3(tmp_path / f"m/{i}.mp3", t, "Art", t, 300 + 100 * i)
    scan(app, tmp_path / "m")
    with app.db.session() as s:
        w = app.writer(s)
        for t in s.query(Track):
            w.update(t, deezer_id=100 + len(t.title), isrc=f"ISRC{t.title.upper()}")
    fake = {
        "/track/": {"artist": {"id": 7}},
        "/artist/7/albums": {"data": [
            {"id": 55, "title": "LP", "record_type": "album", "release_date": "2024-05-01", "cover_xl": None},
            {"id": 56, "title": "Best of", "record_type": "compile", "release_date": "2025-01-01"}]},
        "/album/55/tracks": {"data": [
            {"title": "Intro", "isrc": "OTHER", "duration": 60, "track_position": 1, "disk_number": 1},
            {"title": "One", "isrc": "ISRCONE", "duration": 3, "track_position": 2, "disk_number": 1,
             "artist": {"name": "Art"}},
            {"title": "Two", "isrc": "ISRCTWO", "duration": 3, "track_position": 3, "disk_number": 1}]},
    }

    def get_json(self, url, params=None, cache=True):
        return next((v for k, v in fake.items() if k in url), None)

    monkeypatch.setattr(ApiClient, "get_json", get_json)
    out = regroup.scan(app)
    assert len(out) == 1 and out[0]["title"] == "LP" and {m["title"] for m in out[0]["moves"]} == {"One", "Two"}
    with app.db.session() as s:
        assert regroup.apply(app, s, 55) == 2
    with app.db.session() as s:
        lp = s.query(Album).filter(Album.deezer_id == 55).one()
        moved = {t.title: t.track_no for t in s.query(Track).filter(Track.album_id == lp.id)}
        assert moved == {"One": 2, "Two": 3} and lp.year == 2024
        live = {a.title for a in s.query(Album).filter(Album.deleted.is_(False))}
        assert live == {"LP", "Solo"}  # the emptied singles are gone, the real single stays
    assert regroup.proposals(app) == []
