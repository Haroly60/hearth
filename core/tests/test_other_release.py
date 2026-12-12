"""2026-12-12: WENARO «+INFINITY+» (85 s single) was matched by name to «Infinity» 44neverluv & WENARO (132 s, «emo»)."""

import json

from hearth.db.models import Album, Track
from hearth.library.scanner import scan
from hearth.metadata.matcher import Candidate, Matcher, Scored, other_release, other_releases_back
from tests.conftest import make_mp3

EMO = Candidate(source="deezer", source_id="1477222402", title="Infinity", artists=["44neverluv", "WENARO"],
                album="emo", duration_ms=50_000, isrc="FRX452149183")


def test_the_rule():
    assert other_release(3000, "+INFINITY+", EMO, heard=False)
    assert not other_release(3000, "emo", EMO, heard=False)  # a shorter file of the same album track
    assert not other_release(3000, "+INFINITY+", EMO, heard=True)
    assert not other_release(3000, "+INFINITY+", EMO, heard=False, isrc="FRX452149183")
    assert not other_release(45_000, "+INFINITY+", EMO, heard=False)  # within 10 s


def _scan(app, tmp_path):
    make_mp3(tmp_path / "src" / "a.mp3", "+INFINITY+", "WENARO")
    scan(app, tmp_path / "src")
    with app.db.session() as s:
        return s.query(Track).one().id


def test_import_sends_it_to_review(app, tmp_path, monkeypatch):
    tid = _scan(app, tmp_path)
    monkeypatch.setattr(Matcher, "best", lambda self, *a, **k: Scored(EMO, 0.85, ["длительность отличается на 47 с"]))
    m = Matcher(app)
    monkeypatch.setattr(m, "enrich", lambda *a, **k: None)
    m.run()
    with app.db.session() as s:
        t = s.get(Track, tid)
        assert (t.title, t.match_status) == ("+INFINITY+", "review")
        assert "другой релиз" in json.loads(t.match_note)["reasons"][-1]


def test_an_old_wrong_match_gets_its_tags_back(app, tmp_path):
    tid = _scan(app, tmp_path)
    note = {"source": "deezer", "id": EMO.source_id, "title": "Infinity", "artists": EMO.artists, "album": "emo",
            "duration_ms": 132000, "isrc": EMO.isrc, "reasons": ["длительность отличается на 47 с"]}
    with app.db.session() as s:
        w = app.writer(s)
        t = s.get(Track, tid)
        emo = w.create(Album, id="emo", user_id=app.user_id, title="emo", artists_json=["44neverluv"])
        w.update(t, title="Infinity", artists_json=EMO.artists, album_id=emo.id, isrc=EMO.isrc, deezer_id=1477222402,
                 match_status="auto", match_confidence=0.85, match_note=json.dumps(note, ensure_ascii=False))
    assert other_releases_back(app) == 1 and other_releases_back(app) == 0
    with app.db.session() as s:
        t = s.get(Track, tid)
        assert (t.title, t.artists_json, t.isrc, t.deezer_id, t.match_status) == ("+INFINITY+", ["WENARO"], None, None, "review")
        assert s.get(Album, t.album_id).title == "+INFINITY+" and s.get(Album, "emo").deleted
        assert json.loads(t.match_note)["title"] == "Infinity"  # the proposal is still there for «Принять»
