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
