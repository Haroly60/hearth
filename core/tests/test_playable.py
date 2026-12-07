"""Downloads in the wrong container (HLS → MPEG-TS under .m4a) are remuxed, broken ones are refused."""

import subprocess

import pytest

from hearth.library.probe import ProbeError, ensure_playable, ffmpeg_bin


def _tone(path, fmt):
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=3", "-c:a", "aac", "-f", fmt,
                    str(path)], check=True)


def test_mp4_is_kept(tmp_path):
    p = tmp_path / "a.m4a"
    _tone(p, "mp4")
    assert ensure_playable(p) == p


def test_mpegts_under_m4a_is_remuxed(tmp_path):
    p = tmp_path / "b.m4a"
    _tone(p, "mpegts")
    out = ensure_playable(p)
    assert out.suffix == ".m4a" and out.exists()
    fmt = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=format_name", "-of", "csv=p=0", str(out)],
                         capture_output=True, text=True).stdout
    assert "mp4" in fmt


def test_garbage_is_refused(tmp_path):
    p = tmp_path / "c.m4a"
    p.write_bytes(b"<html>blocked</html>" * 1000)
    with pytest.raises(ProbeError):
        ensure_playable(p)


def _song(path, *args):
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=40", "-c:a", "aac", *args,
                    str(path)], check=True)


def test_cut_download_is_refused(tmp_path):
    """The header says 40 s, the end never came."""
    p = tmp_path / "d.m4a"
    _song(p, "-movflags", "+faststart")
    assert ensure_playable(p) == p
    p.write_bytes(p.read_bytes()[: int(p.stat().st_size * 0.7)])
    with pytest.raises(ProbeError, match="cut"):
        ensure_playable(p)


def test_missing_piece_is_refused(tmp_path):
    """HLS without one of its pieces: the timestamps jump over it, the length looks right."""
    _song(tmp_path / "s.m3u8", "-f", "hls", "-hls_time", "5", "-hls_list_size", "0")
    parts = sorted(tmp_path.glob("s*.ts"), key=lambda x: int(x.stem[1:]))
    assert len(parts) >= 7
    whole, holed = tmp_path / "w.m4a", tmp_path / "h.m4a"
    whole.write_bytes(b"".join(x.read_bytes() for x in parts))
    holed.write_bytes(b"".join(x.read_bytes() for x in parts if x != parts[3]))
    assert ensure_playable(whole).exists()
    with pytest.raises(ProbeError, match="cut"):
        ensure_playable(holed)
