import io

import httpx
from fastapi.testclient import TestClient
from PIL import Image

from hearth.api.app import create_app
from hearth.library import artist_photos as ap


def jpeg(w, h):
    buf = io.BytesIO()
    img = Image.new("RGB", (w, h), (200, 30, 30))
    exif = Image.Exif()
    exif[0x010F] = "SecretCam"  # Make
    img.save(buf, "JPEG", exif=exif)
    return buf.getvalue()


def test_upload_is_cropped_small_and_wins(app, monkeypatch):
    c = TestClient(create_app(app, start_workers=False))
    calls = []
    monkeypatch.setattr(ap, "_deezer_artist", lambda *a: calls.append(a) or None)
    assert c.get("/artists/LXNER/photo").status_code == 404  # off by default: no network at all
    assert not calls and c.get("/artists/photos").json() == {"enabled": False, "have": [], "ver": {}, "user": [], "source": "genius", "pending": 0, "genius": None,
                                                       "genius_failed": False, "genius_key": False}
    assert c.put("/artists/Lxner/photo", content=jpeg(3000, 2000)).status_code == 200
    r = c.get("/artists/LXNER/photo")  # same artist, other spelling
    img = Image.open(io.BytesIO(r.content))
    assert img.format == "WEBP" and img.size == (500, 500) and not img.getexif()
    assert len(r.content) < 60_000
    assert c.get("/artists/photos").json()["user"] == ["lxner"]
    assert c.put("/artists/x/photo", content=b"not an image").status_code == 400
    c.delete("/artists/lxner/photo")
    assert c.get("/artists/Lxner/photo").status_code == 404


def test_network_photo_once_and_not_found_remembered(app, monkeypatch):
    app.cfg.artist_photos = True
    app.cfg.artist_photo_source = "deezer"
    monkeypatch.setattr(ap, "_genius_picture", lambda *a: "")
    calls = []

    def fake(app_, api, name):
        calls.append(name)
        return {"picture_medium": "https://cdn/x/images/artist//250x250.jpg"} if name == "Nobody" else {
            "picture_medium": "https://cdn/x/images/artist/abc/250x250.jpg"}

    monkeypatch.setattr(ap, "_deezer_artist", fake)
    monkeypatch.setattr(ap.ApiClient, "get_bytes", lambda self, url, timeout=None: jpeg(250, 250))
    assert ap.get_or_fetch(app, "Somebody").name == "somebody.webp"
    assert ap.get_or_fetch(app, "Somebody") is not None
    assert ap.get_or_fetch(app, "Nobody") is None and ap.get_or_fetch(app, "Nobody") is None
    assert calls == ["Somebody", "Nobody"]  # one lookup each, «none» remembered


def test_genius_first_deezer_when_it_has_none_and_both_kept(app, monkeypatch):
    """owner 2026-12-21: the photo from Genius; Deezer's where Genius has none; switching keeps both on disk."""
    app.cfg.artist_photos = True
    monkeypatch.setattr(ap, "_genius_picture", lambda app_, api, name: "https://images.genius.com/a.jpg" if name == "drowsyy" else "")
    monkeypatch.setattr(ap, "_deezer_artist", lambda *a: {"picture_medium": "https://cdn/x/images/artist/abc/250x250.jpg"})
    monkeypatch.setattr(ap.ApiClient, "get_bytes", lambda self, url, timeout=None: jpeg(900, 900))
    assert ap.get_or_fetch(app, "drowsyy").name == "drowsyy.genius.webp"
    assert ap.get_or_fetch(app, "Lxner").name == "lxner.webp"  # nothing on Genius
    app.cfg.artist_photo_source = "deezer"
    assert ap.get_or_fetch(app, "drowsyy").name == "drowsyy.genius.webp"  # shown at once, Deezer's in the background
    assert ap.wait_idle()
    assert ap.get_or_fetch(app, "drowsyy").name == "drowsyy.webp"
    app.cfg.artist_photo_source = "genius"
    assert ap.existing(app, "drowsyy").name == "drowsyy.genius.webp"
    assert sorted(ap.known(app)) == ["drowsyy", "lxner"]
    assert Image.open(ap.existing(app, "drowsyy")).size == (400, 400)


def test_a_photo_on_disk_is_served_at_once_while_genius_is_cut_off(app, monkeypatch):
    """owner 2026-12-21 (Windows): the Deezer photo shows at once; Genius is asked in the background and, cut off,
    not again for a while — a page never waits on it."""
    from hearth.metadata import genius

    app.cfg.artist_photos = True
    asked = []

    def down(app_, api, name):
        asked.append(name)
        genius.mark_down(httpx.ConnectError("blocked"))
        raise genius.GeniusDown("x")

    monkeypatch.setattr(ap, "_genius_picture", down)
    monkeypatch.setattr(ap, "_deezer_artist", lambda *a: {"picture_medium": "https://cdn/x/images/artist/abc/250x250.jpg"})
    monkeypatch.setattr(ap.ApiClient, "get_bytes", lambda self, url, timeout=None: jpeg(300, 300))
    ap._source_paths(app, "lxner", "deezer")[0].write_bytes(b"old")
    try:
        assert ap.get_or_fetch(app, "Lxner").name == "lxner.webp"
        assert ap.wait_idle()
        assert asked == ["Lxner"]
        assert ap.get_or_fetch(app, "Lxner").name == "lxner.webp" and ap.pending() == 0  # not asked again
        assert asked == ["Lxner"]
        assert not ap._source_paths(app, "lxner", "genius")[1].exists()  # cut off is not «nothing there»
        assert ap.get_or_fetch(app, "Somebody").name == "somebody.webp"  # nothing on disk: Deezer, without Genius
        assert asked == ["Lxner"]
    finally:
        genius.reset()


def test_a_month_old_photo_is_asked_again_and_shown_meanwhile(app, monkeypatch):
    """owner 2026-12-21: photos are looked up again once a month; the old one stays until a new one comes."""
    import os
    import time

    app.cfg.artist_photos = True
    monkeypatch.setattr(ap, "_genius_picture", lambda *a: "https://images.genius.com/new.jpg")
    monkeypatch.setattr(ap.ApiClient, "get_bytes", lambda self, url, timeout=None: jpeg(500, 500))
    p = ap._source_paths(app, "lxner", "genius")[0]
    p.write_bytes(b"old")
    month = time.time() - 31 * 86_400
    os.utime(p, (month, month))
    assert ap.get_or_fetch(app, "Lxner") == p  # at once, the old one
    assert ap.wait_idle()
    assert p.read_bytes() != b"old" and time.time() - p.stat().st_mtime < 60
    monkeypatch.setattr(ap, "_genius_picture", lambda *a: "")  # a month later Genius has none: the old one stays
    os.utime(p, (month, month))
    ap.get_or_fetch(app, "Lxner")
    assert ap.wait_idle() and p.exists() and ap.existing(app, "Lxner") == p
    assert ap.get_or_fetch(app, "Lxner") == p and ap.pending() == 0  # «none» marked: not asked every time


def test_photo_addresses_change_only_with_their_own_photo_and_headers_are_kept(app, monkeypatch):
    """owner 2026-12-22: photos, the background and the description are on the device, yet every visit loaded them."""
    import os

    from fastapi.testclient import TestClient

    from hearth.api.app import create_app
    from hearth.metadata.http import ApiClient

    a = ap._source_paths(app, "lxner", "genius")[0]
    a.write_bytes(ap.encode(jpeg(300, 300), 400))
    os.utime(a, (1000, 1000))
    c = TestClient(create_app(app, start_workers=False))
    v = c.get("/artists/photos").json()["ver"]
    assert v == {"lxner": 1_000_000}
    assert "immutable" in c.get("/artists/Lxner/photo", params={"v": 1}).headers["cache-control"]
    assert c.get("/artists/Lxner/photo").headers["cache-control"] == "no-cache"

    got = []
    monkeypatch.setattr(ApiClient, "get_bytes", lambda self, url, timeout=None: got.append(url) or jpeg(2400, 800))
    url = "https://images.genius.com/abc.2400x800x1.jpg"
    r = c.get("/artists/header", params={"u": url})
    assert r.status_code == 200 and "immutable" in r.headers["cache-control"]
    assert c.get("/artists/header", params={"u": url}).status_code == 200 and got == [url]  # from the disk now
    assert c.get("/artists/header", params={"u": "http://127.0.0.1/x.jpg"}).status_code == 404  # not a proxy


def genius_none(size=(1000, 1000)):
    """Like default_cover_image.png: a pale grey square with a darker face."""
    from PIL import ImageDraw

    img = Image.new("RGB", size, (153, 153, 153))
    w = size[0]
    ImageDraw.Draw(img).ellipse((w * 0.3, w * 0.3, w * 0.7, w * 0.7), outline=(119, 119, 119), width=w // 20)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def test_genius_placeholder_is_no_photo(app, monkeypatch):
    """owner 2026-12-22: grey Genius faces instead of photos; there Deezer's shows, as before."""
    app.cfg.artist_photos = True
    monkeypatch.setattr(ap, "_genius_picture", lambda *a: "https://assets.genius.com/images/renamed.png")
    monkeypatch.setattr(ap, "_deezer_artist", lambda *a: {"picture_medium": "https://cdn/x/images/artist/abc/250x250.jpg"})
    monkeypatch.setattr(ap.ApiClient, "get_bytes", lambda self, url, timeout=None: genius_none() if "genius" in url else jpeg(250, 250))
    assert ap.get_or_fetch(app, "yiko").name == "yiko.webp"

    # saved before the fix: gone at the start, the real ones stay (black-and-white too), another device cannot bring it back
    grey = ap.encode(genius_none(), 400)
    bad, good, bw = (ap._source_paths(app, k, "genius")[0] for k in ("n95", "lxner", "bw"))
    bad.write_bytes(grey)
    good.write_bytes(ap.encode(jpeg(300, 300), 400))
    buf = io.BytesIO()
    Image.linear_gradient("L").convert("RGB").save(buf, "PNG")
    bw.write_bytes(ap.encode(buf.getvalue(), 400))
    assert ap.drop_genius_placeholders(app) == 1
    assert not bad.exists() and good.exists() and bw.exists()
    assert not ap.sync_write(app, bad.name, grey, 1000) and not bad.exists()


def test_real_pic():
    from hearth.metadata.genius import real_pic

    assert real_pic("https://assets.genius.com/images/default_cover_image.png?1") is None
    assert real_pic("https://images.genius.com/default_avatar_300.png") is None and real_pic(None) is None
    assert real_pic("https://images.genius.com/a.1000x1000x1.png")
