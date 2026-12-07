"""A track that comes as a list of small pieces (HLS, SoundCloud). Done here and not by yt-dlp: over a connection that
breaks it loses everything with one piece, and resumed it leaves a piece out and says nothing (2026-12-08: 175 s of
«Привычка» instead of 195). Here every piece is whole or the download goes on; the ones that came stay."""

from __future__ import annotations

import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urljoin

import httpx

from ...library.probe import ffmpeg_bin

# a connection that hangs at the handshake (2026-12-08, a friend's report) is dropped soon and asked for anew
PIECE_S = 20  # one piece is tried again this long before the links are asked for anew


class NotPlain(Exception):
    """Encrypted, byte ranges, a list of lists: for yt-dlp."""


def parts(playlist: str, base: str) -> list[str]:
    """URLs in order, the init piece first."""
    if not playlist.startswith("#EXTM3U") or "#EXT-X-ENDLIST" not in playlist or re.search(
            r"#EXT-X-(STREAM-INF|BYTERANGE|KEY:(?!METHOD=NONE))|#EXT-X-MAP:.*BYTERANGE", playlist):
        raise NotPlain
    init = re.findall(r'#EXT-X-MAP:.*?URI="([^"]+)"', playlist)
    if len(init) > 1:
        raise NotPlain
    return [urljoin(base, u) for u in (*init, *(x.strip() for x in playlist.splitlines() if x.strip() and x[0] != "#"))]


def fetch(url: str, headers: dict, dest: Path, name: str, ext: str, proxy: str | None = None) -> Path:
    """One go over the missing pieces. A network error leaves the others in `dest`: call again (youtube.persist)."""
    with httpx.Client(headers=headers, timeout=httpx.Timeout(10, connect=5), follow_redirects=True, proxy=proxy) as http:
        def load(u: str) -> httpx.Response:
            end, wait = time.monotonic() + PIECE_S, 0.2
            while True:
                try:
                    return http.get(u).raise_for_status()  # shorter than announced = an error of httpx
                except httpx.TransportError:
                    if time.monotonic() + wait > end:
                        raise
                time.sleep(wait)
                wait = min(wait * 2, 1.5)

        urls = parts(load(url).text, url)

        def get(k: int) -> None:
            p = dest / f"{name}.{len(urls)}.{k:04d}.piece"
            if p.exists():
                return
            data = load(urls[k]).content
            tmp = p.with_suffix(".tmp")
            tmp.write_bytes(data)
            tmp.replace(p)

        errors = []
        with ThreadPoolExecutor(4) as pool:
            for f in [pool.submit(get, k) for k in range(len(urls))]:
                if (e := f.exception()) is not None:
                    errors.append(e)
        if errors:
            raise errors[0]
    raw, out = dest / f"{name}.raw", dest / f"{name}.{ext}"
    pieces = [dest / f"{name}.{len(urls)}.{k:04d}.piece" for k in range(len(urls))]
    with raw.open("wb") as f:
        for p in pieces:
            f.write(p.read_bytes())
    r = subprocess.run([ffmpeg_bin(), "-v", "error", "-nostdin", "-y", "-i", str(raw), "-map", "0:a:0", "-c", "copy", str(out)],
                       capture_output=True)
    if r.returncode != 0:
        raise NotPlain
    for p in (raw, *pieces):
        p.unlink(missing_ok=True)
    return out
