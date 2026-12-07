"""A track in pieces over a connection that breaks: every piece, in order, or an error — never a shorter file."""

import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from hearth.ingest.sources import hls
from hearth.ingest.sources.base import is_net_error
from hearth.ingest.sources.youtube import persist
from hearth.library.probe import decoded_seconds, ensure_playable

from .conftest import make_mp3


@pytest.fixture
def site(tmp_path):
    """(url, breaks): the first `breaks[path]` requests of a piece end in the middle."""
    src = make_mp3(tmp_path / "a.mp3", "S", "A", secs=12)
    web = tmp_path / "web"
    web.mkdir()
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(src), "-vn", "-c:a", "aac", "-f", "hls", "-hls_time", "2", "-hls_list_size", "0",
                    "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4", str(web / "p.m3u8")], check=True)
    breaks: dict[str, int] = {}

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            data = (web / self.path[1:]).read_bytes()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if breaks.get(self.path, 0) > 0:
                breaks[self.path] -= 1
                data = data[:len(data) // 2]
            self.wfile.write(data)

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}/p.m3u8", breaks
    srv.shutdown()


def test_broken_pieces_are_asked_for_again(site, tmp_path, monkeypatch):
    url, breaks = site
    breaks.update({"/p1.m4s": 2, "/p3.m4s": 1})
    out = hls.fetch(url, {}, tmp_path, "x", "m4a")
    assert decoded_seconds(ensure_playable(out)) > 11.8
    assert not list(tmp_path.glob("x*.piece"))


def test_pieces_that_came_stay_for_the_next_go(site, tmp_path, monkeypatch):
    url, breaks = site
    monkeypatch.setattr(hls, "PIECE_S", 0)
    breaks["/p3.m4s"] = 2
    with pytest.raises(Exception) as e:
        hls.fetch(url, {}, tmp_path, "x", "m4a")
    assert is_net_error(e.value) and len(list(tmp_path.glob("x*.piece"))) >= 5
    assert decoded_seconds(persist(lambda: hls.fetch(url, {}, tmp_path, "x", "m4a"), tmp_path)) > 11.8


def test_what_is_not_the_connection_is_not_repeated(tmp_path):
    n = []

    def run():
        n.append(1)
        raise RuntimeError("This video is DRM protected")

    with pytest.raises(RuntimeError):
        persist(run, tmp_path)
    assert len(n) == 1
    with pytest.raises(hls.NotPlain):
        hls.parts('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\na.ts\n#EXT-X-ENDLIST', "http://x/")
