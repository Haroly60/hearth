import os

from sqlalchemy import func, select

from hearth.db.models import Album, File, OpLog, Track
from hearth.library.probe import audio_hash
from hearth.library.scanner import scan
from hearth.library.tags import clean_title, split_artists, strip_artist_prefix

from .conftest import make_mp3


def test_audio_hash_ignores_tags(tmp_path):
    a = make_mp3(tmp_path / "a.mp3", "One", "X")
    import mutagen

    h1 = audio_hash(a)
    m = mutagen.File(a, easy=True)
    m["title"] = "Totally different title"
    m.save()
    assert audio_hash(a) == h1


def test_scan_is_idempotent_and_dedupes(app, tmp_path):
    src = tmp_path / "src"
    make_mp3(src / "A/01.mp3", "Song One", "Artist A", "Alb", 440, track=1)
    make_mp3(src / "A/02.mp3", "Song Two (feat. Guest)", "Artist A", "Alb", 550, track=2)
    make_mp3(src / "B/single.mp3", "Lonely (pesni.fm)", "B/C", "", 660)
    os.makedirs(src / "dup")
    (src / "dup/copy.mp3").write_bytes((src / "A/01.mp3").read_bytes())

    r1 = scan(app, src)
    assert r1.added == 3 and r1.duplicates == 1 and not r1.errors
    with app.db.session() as s:
        ops_before = s.scalar(select(func.count()).select_from(OpLog))
        tracks = {t.title: t for t in s.scalars(select(Track))}
        assert tracks["Song Two"].artists_json == ["Artist A", "Guest"]
        assert tracks["Lonely"].artists_json == ["B", "C"]
        assert s.scalar(select(func.count()).select_from(Album)) == 2
        f = s.get(File, tracks["Song One"].file_hash)
        assert f.path_rel == "Artist A/Alb/01 - Song One.mp3"
        assert (app.cfg.lib_root / f.path_rel).exists()

    r2 = scan(app, src)
    assert r2.added == 0 and r2.unchanged == 4
    with app.db.session() as s:
        assert s.scalar(select(func.count()).select_from(OpLog)) == ops_before
        assert s.scalar(select(func.count()).select_from(Track)) == 3


def test_tag_helpers():
    assert split_artists("Платина/OG Buda") == ["Платина", "OG Buda"]
    assert split_artists(["лоре́н & drowsyy"]) == ["лоре́н", "drowsyy"]
    assert split_artists("Suziksss feat TonyKlip") == ["Suziksss", "TonyKlip"]
    assert clean_title("Утопаю (prod. by ICE TROUBLE x tenoji)") == ("Утопаю", [])
    assert clean_title("Кащенко (feat. PowerpuffLuv)") == ("Кащенко", ["PowerpuffLuv"])


def test_title_cleanup_from_rip_sites():
    assert clean_title("Track 10 ft. miitsu") == ("Track 10", ["miitsu"])
    assert clean_title("Track 12 /LUV3MEMORE") == ("Track 12", ["LUV3MEMORE"])
    assert strip_artist_prefix("GONE-Fludd-ПЛОХАЯ", ["GONE.Fludd"]) == "ПЛОХАЯ"
    assert strip_artist_prefix("GONE-Fludd-3D-КАТАЛОГ-prod-by-CAKEBOY", ["GONE.Fludd"]) == "3D КАТАЛОГ"
    assert strip_artist_prefix("Навсегда", ["zeekayo"]) == "Навсегда"
    assert strip_artist_prefix("Drowsyy", ["drowsyy"]) == "Drowsyy"


def test_folder_cover_used_when_no_embedded_art(app, tmp_path):
    from PIL import Image

    from hearth.db.models import Album

    make_mp3(tmp_path / "Alb/01.mp3", "Song", "Art", "Alb", 440, track=1)
    Image.new("RGB", (64, 64), (200, 30, 30)).save(tmp_path / "Alb/folder.jpg")
    scan(app, tmp_path)
    with app.db.session() as s:
        a = s.scalars(select(Album)).one()
        assert a.cover_file_hash
        t = s.scalars(select(Track)).one()
        assert t.palette_json and t.palette_json[0].startswith("#c")
