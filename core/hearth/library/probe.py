"""ffprobe/ffmpeg helpers: stream info and the tag-independent audio hash."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

LOSSLESS_CODECS = {"flac", "alac", "wavpack", "ape", "tta"}
AUDIO_EXTS = {".mp3", ".m4a", ".mp4", ".aac", ".opus", ".ogg", ".oga", ".flac", ".wav", ".wv", ".aiff", ".aif"}


class ProbeError(RuntimeError):
    pass


@dataclass
class AudioInfo:
    codec: str
    format: str  # storage extension without dot
    bitrate: int | None
    sample_rate: int | None
    duration_ms: int
    lossless: bool

    @property
    def needs_flac(self) -> bool:
        """ALAC/WAV/AIFF are converted to FLAC losslessly (SPEC §6.3)."""
        return self.lossless and self.codec != "flac" or self.codec.startswith("pcm_")


def ffmpeg_bin() -> str:
    return shutil.which("ffmpeg") or "ffmpeg"


def ffprobe_bin() -> str:
    return shutil.which("ffprobe") or "ffprobe"


def probe(path: Path) -> AudioInfo:
    r = subprocess.run(
        [ffprobe_bin(), "-v", "error", "-print_format", "json", "-show_format", "-show_streams",
         "-select_streams", "a:0", str(path)],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        raise ProbeError(r.stderr.strip() or "ffprobe failed")
    data = json.loads(r.stdout)
    streams = data.get("streams") or []
    if not streams:
        raise ProbeError("no audio stream")
    st, fmt = streams[0], data.get("format", {})
    codec = st.get("codec_name", "unknown")
    dur = float(st.get("duration") or fmt.get("duration") or 0)
    if dur <= 0:
        raise ProbeError("zero duration")
    br = st.get("bit_rate") or fmt.get("bit_rate")
    ext = path.suffix.lower().lstrip(".")
    if ext in ("oga",):
        ext = "ogg"
    lossless = codec in LOSSLESS_CODECS or codec.startswith("pcm_")
    return AudioInfo(
        codec=codec,
        format=ext,
        bitrate=int(br) if br else None,
        sample_rate=int(st["sample_rate"]) if st.get("sample_rate") else None,
        duration_ms=round(dur * 1000),
        lossless=lossless,
    )


def audio_hash(path: Path) -> str:
    """sha256 of the raw audio packets (stream copy, no container/tags): retagging never changes it."""
    proc = subprocess.Popen(
        [ffmpeg_bin(), "-v", "error", "-nostdin", "-i", str(path), "-map", "0:a:0", "-c", "copy", "-f", "data", "-"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    h = hashlib.sha256()
    assert proc.stdout is not None
    for chunk in iter(lambda: proc.stdout.read(1 << 20), b""):
        h.update(chunk)
    _, err = proc.communicate()
    if proc.returncode != 0:
        raise ProbeError(err.decode(errors="replace").strip() or "ffmpeg hash failed")
    return h.hexdigest()


def to_flac(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".tmp.flac")
    r = subprocess.run(
        [ffmpeg_bin(), "-v", "error", "-nostdin", "-y", "-i", str(src), "-map", "0:a:0", "-c:a", "flac",
         "-compression_level", "8", str(tmp)],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise ProbeError(r.stderr.strip())
    tmp.replace(dst)
