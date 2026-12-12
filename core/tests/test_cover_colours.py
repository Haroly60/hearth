"""2026-12-12: «Песочный Человек» (17 SEVENTEEN) played in the system blue, dark covers with a small bright spot grey."""

import io

from PIL import Image

from hearth.db.models import Album, Cover, Track
from hearth.library.covers import store_cover
from hearth.library.genres import backfill_palettes, recolour_covers
from hearth.library.scanner import scan
from hearth.metadata.palette import LOUD, _chroma, _rgb, extract_palette
from tests.conftest import make_mp3


def dark_with_spot(share: float) -> bytes:
    img = Image.new("RGB", (200, 200))
    img.putdata([(x // 3, x // 3, x // 3 + 2) for _y in range(200) for x in range(200)])  # many greys, as in a photo
    side = int(200 * share ** 0.5)
    img.paste((220, 13, 84), (0, 0, side, side))
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def loud(palette):
    return [h for h in palette if _chroma(_rgb(h)) >= LOUD]


def test_a_small_bright_spot_is_kept():
    assert loud(extract_palette(dark_with_spot(0.015))) == ["#dc0d54"]  # old code: none
    assert not loud(extract_palette(dark_with_spot(0.005)))  # a speck is not the cover's colour


def test_tracks_of_an_album_take_its_cover_colours(app, tmp_path):
    for i, t in enumerate(["A", "B"], 1):
        make_mp3(tmp_path / "src" / f"{i}.mp3", t, "17 SEVENTEEN", "Песочный Человек", freq=300 + 100 * i)
    scan(app, tmp_path / "src")
    with app.db.session() as s:
        w = app.writer(s)
        cover = store_cover(s, w, app.cfg.covers_dir, dark_with_spot(0.5), "deezer")
        for a in s.query(Album).all():
            w.update(a, cover_file_hash=cover.hash)
        for t in s.query(Track).all():
            w.update(t, palette_json=cover.palette_json if t.title == "A" else None)
    assert backfill_palettes(app) == 1 and backfill_palettes(app) == 0
    with app.db.session() as s:
        assert all(loud(t.palette_json) for t in s.query(Track).all())


def test_old_grey_colours_are_redone_once(app):
    with app.db.session() as s:
        cover = store_cover(s, app.writer(s), app.cfg.covers_dir, dark_with_spot(0.015), "deezer")
        app.writer(s).update(cover, palette_json=["#141416", "#000000"])  # as the old code saw it
    assert recolour_covers(app) == 1 and recolour_covers(app) == 0
    with app.db.session() as s:
        assert loud(s.query(Cover).one().palette_json)


def test_a_colour_in_several_shades_beats_one_bigger_patch():
    """drowsyy «nwb+»: a dark-blue shadow was the biggest single colour; pink-violet in three shades is the cover."""
    img = Image.new("RGB", (200, 200), (15, 53, 92))  # dark blue, 34 %
    shades = [(60, 21, 60), (86, 35, 85), (125, 55, 119)]
    for i, c in enumerate(shades):
        img.paste(c, (0, 68 + 44 * i, 200, 68 + 44 * (i + 1)))  # three violet bands, 22 % each
    out = io.BytesIO()
    img.save(out, "PNG")
    first = extract_palette(out.getvalue())[0]
    assert first == "#7d3777"  # the liveliest violet, not the blue (old code: #0f355c)
