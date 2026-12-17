"""ffprobe/ffmpeg helpers: stream info and the tag-independent audio hash."""

from __future__ import annotations

import hashlib
import json
import os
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


def tool(name: str) -> str | None:
    """ffmpeg / ffprobe / fpcalc: the installed app ships its own (HEARTH_BIN, set by Electron), else PATH."""
    if d := os.environ.get("HEARTH_BIN"):
        for p in (Path(d) / name, Path(d) / f"{name}.exe"):
            if p.exists():
                return str(p)
    return shutil.which(name)


def ffmpeg_bin() -> str:
    return tool("ffmpeg") or "ffmpeg"


def ffmpeg_dir() -> str | None:
    """For yt-dlp's `ffmpeg_location`: without ffmpeg it cannot fix HLS (SoundCloud) downloads."""
    p = tool("ffmpeg")
    return str(Path(p).parent) if p else None


_REMUX_EXT = {"aac": "m4a", "mp3": "mp3", "opus": "opus", "vorbis": "ogg", "flac": "flac"}


def ensure_playable(path: Path) -> Path:
    """A downloaded file the player can decode, or ProbeError (2026-12-05: on Windows SoundCloud tracks in
    «Поток» were skipped as unplayable). A stream in the wrong container (MPEG-TS / raw ADTS from HLS,
    an extension that lies) is remuxed by stream copy — never re-encoded; then all of it must decode to the
    length the file claims (a cut download keeps the full length in its header)."""
    r = subprocess.run([ffprobe_bin(), "-v", "error", "-print_format", "json", "-show_format", "-show_streams",
                        "-select_streams", "a:0", str(path)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise ProbeError(r.stderr.strip()[:200] or "ffprobe failed")
    data = json.loads(r.stdout)
    streams = data.get("streams") or []
    if not streams:
        raise ProbeError("no audio stream")
    codec = streams[0].get("codec_name", "")
    fmt = (data.get("format") or {}).get("format_name", "")
    ext = path.suffix.lower().lstrip(".")
    ok_fmt = {"m4a": "mp4", "mp4": "mp4", "mp3": "mp3", "opus": "ogg", "ogg": "ogg", "flac": "flac", "wav": "wav",
              "webm": "webm"}.get(ext)
    if ok_fmt is None or ok_fmt not in fmt.split(","):
        want = _REMUX_EXT.get(codec)
        if want is None:
            raise ProbeError(f"unsupported container {fmt} / {codec}")
        out = path.with_name(path.stem + ".fixed." + want)
        args = [ffmpeg_bin(), "-v", "error", "-nostdin", "-y", "-i", str(path), "-map", "0:a:0", "-c", "copy"]
        if want == "m4a":
            args += ["-bsf:a", "aac_adtstoasc", "-movflags", "+faststart"]
        rr = subprocess.run([*args, str(out)], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if rr.returncode != 0:
            out.unlink(missing_ok=True)
            raise ProbeError(f"remux {fmt}->{want} failed: {rr.stderr.strip()[:200]}")
        path.unlink(missing_ok=True)
        path = out.replace(path.with_suffix("." + want))
    have, want_s = decoded_seconds(path), probe(path).duration_ms / 1000
    if have < want_s - CUT_S:
        raise ProbeError(f"cut: {have:.0f} s of sound, the file says {want_s:.0f} s")
    return path


CUT_S = 2.0  # decoder padding and rounding are far below it


def decoded_seconds(path: Path) -> float:
    """How much sound there really is: samples counted, not timestamps (those jump over a missing piece)."""
    rate = 8000
    p = subprocess.Popen([ffmpeg_bin(), "-v", "error", "-nostdin", "-i", str(path), "-map", "0:a:0", "-ac", "1",
                          "-ar", str(rate), "-f", "s16le", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert p.stdout is not None
    n = sum(len(b) for b in iter(lambda: p.stdout.read(1 << 18), b""))
    if p.wait() != 0:
        raise ProbeError("does not decode")
    return n / 2 / rate


def ffprobe_bin() -> str:
    return tool("ffprobe") or "ffprobe"


def probe(path: Path) -> AudioInfo:
    r = subprocess.run(
        [ffprobe_bin(), "-v", "error", "-print_format", "json", "-show_format", "-show_streams",
         "-select_streams", "a:0", str(path)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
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
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if r.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise ProbeError(r.stderr.strip())
    tmp.replace(dst)
