"""2026-12-20, a friend in Russia: «На грязном (Диана)» was replaced in the stores there by a censored «На красном
(Диана)», and the app looked for the renamed one. The same barcode in the American store has the original."""
import pytest

from hearth.ingest import pipeline as P
from hearth.ingest.canon import Canon
from hearth.ingest.scoring import AUTO, AudioEvidence, score
from hearth.ingest.sources.base import AudioCandidate

US = {"wrapperType": "track", "trackNumber": 4, "discNumber": 1, "trackName": "На Грязном (Диана) [feat. X]",
      "trackTimeMillis": 126154, "trackExplicitness": "explicit", "previewUrl": "https://it/p.m4a"}


def ingest(app, monkeypatch, where=("BY", "RU"), rows=(US,), fail=False):
    ing = P.Ingest(app, sources=[])
    asked = []

    def get_json(url, params=None, **kw):
        if "/album/" in url:
            return {"id": 9, "upc": "36165"}
        if "itunes" in url:
            asked.append(params)
            if fail:
                raise OSError("no connection")
            return {"results": [{"wrapperType": "collection"}, *rows]}
        if "/track/" in url:
            return {"id": 5, "title": "На красном (Диана)", "artist": {"name": "Платина"}, "duration": 126, "isrc": "RU1",
                    "track_position": 4, "disk_number": 1, "album": {"id": 9, "title": "Sosa Muzik"},
                    "explicit_lyrics": True, "available_countries": list(where), "preview": "https://dz/censored.mp3"}
        return None
    monkeypatch.setattr(ing.api, "get_json", get_json)
    return ing, asked


def canon():
    return Canon(title="На красном (Диана)", artists=["Платина"], duration_ms=126_000, isrc="RU1", explicit=True,
                 album="Sosa Muzik", deezer_id="5", preview="https://dz/censored.mp3", cover_url="x")


def test_the_original_is_looked_for(app, monkeypatch):
    ing, asked = ingest(app, monkeypatch)
    c = ing.complete(canon())
    assert c.title == "На Грязном (Диана)" and c.extra["store_title"] == "На красном (Диана)"
    assert c.deezer_id == "5" and c.isrc is None and c.extra["sensitive"]  # the album page still knows its row
    assert c.preview == "https://it/p.m4a" and asked[0]["country"] == "US"
    again = ing.complete(Canon.from_json(c.to_json()))
    assert again.title == c.title and len(asked) == 1


def test_the_reference_is_the_originals(app, monkeypatch, tmp_path):
    ing, _ = ingest(app, monkeypatch)
    got = []
    monkeypatch.setattr(ing.api, "get_bytes", lambda u: got.append(u) or b"x")
    ing._reference(ing.complete(canon()), tmp_path)
    assert got == ["https://it/p.m4a"]


@pytest.mark.parametrize("kw", [
    {"where": ["RU"] + [f"C{i}" for i in range(200)]},  # sold everywhere: not an edition, nobody is asked
    {"rows": ()}, {"rows": ({**US, "trackNumber": 5},)}, {"rows": ({**US, "trackTimeMillis": 190_000},)},
    {"rows": ({**US, "trackExplicitness": "cleaned"},)}, {"fail": True},
])
def test_otherwise_nothing_changes(app, monkeypatch, kw):
    ing, asked = ingest(app, monkeypatch, **kw)
    c = ing.complete(canon())
    assert c.title == "На красном (Диана)" and c.isrc == "RU1" and "reference" not in c.extra
    assert bool(asked) == ("where" not in kw)
    assert ("edition_checked" in c.extra) == ("rows" in kw)  # no answer is asked again next time


def test_the_same_title_only_gets_the_clean_reference(app, monkeypatch):
    ing, _ = ingest(app, monkeypatch, rows=({**US, "trackName": "На красном (Диана)"},))
    c = ing.complete(canon())
    assert "store_title" not in c.extra and c.isrc == "RU1" and c.extra["reference"] == "https://it/p.m4a"


def test_the_renamed_file_is_not_taken_by_itself():
    c = Canon(title="На Грязном (Диана)", artists=["Платина"], duration_ms=126_000, explicit=True,
              extra={"store_title": "На красном (Диана)"})
    ev = AudioEvidence(fingerprint_sim=0.97, duration_ms=126_000)

    def s(t):
        return score(c, AudioCandidate(source="youtube", id="a", title=t, artists=["Платина"], duration_ms=126_000), ev)
    assert s("На грязном (Диана)").value >= AUTO > s("На красном (Диана)").value
    assert s("На красном (Диана)").fallback == "censored"
