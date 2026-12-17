"""Chromaprint fingerprints (fpcalc, or ffmpeg's chromaprint muxer as a fallback), AcoustID lookups,
and a local fingerprint-correlation check against 30-second store previews.

Everything here is an optional *signal*: no key / no tool / no answer means "no bonus", never "not found".
"""

from __future__ import annotations

import hashlib
import json
import os
import struct
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from ..db.models import Fingerprint
from ..db.ops import now_ms
from ..library.probe import ffmpeg_bin
from .http import ApiClient


def find_fpcalc(configured: str = "") -> str | None:
    """Configured path -> $HEARTH_FPCALC -> PATH -> bundled next to the app (Windows build)."""
    for cand in (configured, os.environ.get("HEARTH_FPCALC", "")):
        if cand and Path(cand).exists():
            return cand
    from ..library.probe import tool

    if found := tool("fpcalc"):
        return found
    base = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    for p in (base / "fpcalc.exe", base / "bin" / "fpcalc.exe", base / "fpcalc"):
        if p.exists():
            return str(p)
    return None


def _ffmpeg_has_chromaprint() -> bool:
    r = subprocess.run([ffmpeg_bin(), "-hide_banner", "-muxers"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    return " chromaprint " in r.stdout


@dataclass
class FP:
    duration: float
    raw: list[int]  # uint32 sub-fingerprints, ~8 per second
    compressed: str | None = None  # base64 form for AcoustID


class Fingerprinter:
    def __init__(self, fpcalc_path: str = ""):
        self.fpcalc = find_fpcalc(fpcalc_path)
        self.ffmpeg_ok = self.fpcalc is None and _ffmpeg_has_chromaprint()

    @property
    def available(self) -> bool:
        return bool(self.fpcalc or self.ffmpeg_ok)

    def compute(self, path: Path, length_s: int = 600) -> FP | None:
        if self.fpcalc:
            return self._fpcalc(path, length_s)
        if self.ffmpeg_ok:
            return self._ffmpeg(path, length_s)
        return None

    def _fpcalc(self, path: Path, length_s: int) -> FP | None:
        raw = subprocess.run([self.fpcalc, "-raw", "-json", "-length", str(length_s), str(path)],
                             capture_output=True, text=True, encoding="utf-8", errors="replace")
        comp = subprocess.run([self.fpcalc, "-json", "-length", "120", str(path)], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if raw.returncode != 0:
            return None
        r = json.loads(raw.stdout)
        c = json.loads(comp.stdout) if comp.returncode == 0 else {}
        return FP(float(r.get("duration", 0)), [int(x) & 0xFFFFFFFF for x in r.get("fingerprint", [])],
                  c.get("fingerprint"))

    def _ffmpeg(self, path: Path, length_s: int) -> FP | None:
        base = [ffmpeg_bin(), "-v", "error", "-nostdin", "-i", str(path), "-map", "0:a:0"]
        raw = subprocess.run([*base, "-t", str(length_s), "-f", "chromaprint", "-fp_format", "raw", "-"],
                             capture_output=True)
        if raw.returncode != 0 or not raw.stdout:
            return None
        comp = subprocess.run([*base, "-t", "120", "-f", "chromaprint", "-fp_format", "base64", "-"],
                              capture_output=True, text=True, encoding="utf-8", errors="replace")
        dur = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                              str(path)], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout.strip()
        n = len(raw.stdout) // 4
        ints = list(struct.unpack(f"<{n}I", raw.stdout[: n * 4]))
        return FP(float(dur or 0), ints, comp.stdout.strip() or None)


def correlate(a: list[int], b: list[int], min_overlap: int = 80) -> tuple[float, int]:
    """Best share of equal bits between two raw fingerprints over all alignments (b slides over a).
    Same recording ≈ 0.85-0.95; unrelated audio ≈ 0.5 (≤ ~0.6 at the best random offset)."""
    if len(a) < min_overlap or len(b) < min_overlap:
        return 0.0, 0
    best, best_off = 0.0, 0
    for off in range(-(len(b) - min_overlap), len(a) - min_overlap + 1):
        i0, j0 = max(0, off), max(0, -off)
        n = min(len(a) - i0, len(b) - j0)
        if n < min_overlap:
            continue
        diff = 0
        for k in range(n):
            diff += (a[i0 + k] ^ b[j0 + k]).bit_count()
        sim = 1.0 - diff / (32.0 * n)
        if sim > best:
            best, best_off = sim, off
    return best, best_off


MATCH_SIM = 0.72  # at or above: same recording
MISMATCH_SIM = 0.62  # below: a different recording/version (sped up, live, other song)


class FingerprintService:
    def __init__(self, app, api: ApiClient):
        self.app = app
        self.api = api
        self.fp = Fingerprinter(getattr(app.cfg, "fpcalc_path", ""))
        self.key = os.environ.get("HEARTH_ACOUSTID_KEY") or app.cfg.acoustid_key

    def local(self, file_hash: str, path: Path) -> FP | None:
        """Fingerprint of a library file, cached in SQLite by audio hash."""
        with self.app.db.session() as s:
            row = s.get(Fingerprint, file_hash)
            if row is not None:
                return FP(row.duration, json.loads(row.raw_json), row.compressed)
        if not self.fp.available:
            return None
        fp = self.fp.compute(path)
        if fp is None:
            return None
        with self.app.db.session() as s:
            s.merge(Fingerprint(key=file_hash, duration=fp.duration, raw_json=json.dumps(fp.raw),
                                compressed=fp.compressed, created_at=now_ms()))
        return fp

    def preview(self, cache_key: str, url: str) -> FP | None:
        """Fingerprint of a store preview (signed URLs expire, so the cache key is the candidate id)."""
        key = "preview:" + cache_key
        with self.app.db.session() as s:
            row = s.get(Fingerprint, key)
            # an empty row = a preview that could not be read: asked again after an hour. (2026-12-07: an expired link or
            # a network failure was stored as «no fingerprint» forever — 96 of 167 previews, no audio check for them)
            if row is not None and (row.raw_json != "[]" or now_ms() - row.created_at < 3_600_000):
                return FP(row.duration, json.loads(row.raw_json)) if row.raw_json != "[]" else None
        if not self.fp.available:
            return None
        data = self.api.get_bytes(url)
        if not data and cache_key.startswith("deezer:"):  # the signed link lives 15 minutes: a fresh one
            from .sources import Deezer

            try:
                c = Deezer(self.api).track(cache_key.removeprefix("deezer:"), fresh=True)
                data = self.api.get_bytes(c.preview) if c and c.preview else None
            except Exception:
                data = None
        if not data:
            return None  # not downloaded: unknown, not «broken» — nothing is remembered
        with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as f:
            f.write(data)
            tmp = Path(f.name)
        try:
            fp = self.fp.compute(tmp, 60)
        finally:
            tmp.unlink(missing_ok=True)
        with self.app.db.session() as s:  # broken files too, so we don't download them at every search
            s.merge(Fingerprint(key=key, duration=fp.duration if fp else 0, raw_json=json.dumps(fp.raw if fp else []),
                                compressed=None, created_at=now_ms()))
        return fp

    def acoustid(self, fp: FP) -> list[dict]:
        """AcoustID recordings for a fingerprint ([] when no key, no match or service down)."""
        if not self.key or not fp.compressed:
            return []
        params = {"client": self.key, "duration": str(int(fp.duration)), "fingerprint": fp.compressed,
                  "meta": "recordings", "format": "json"}
        cache_key = "acoustid:" + hashlib.sha256((fp.compressed + str(int(fp.duration))).encode()).hexdigest()
        try:
            res = self.api.post_form_json("https://api.acoustid.org/v2/lookup", params, cache_key=cache_key)
        except Exception:
            return []
        if not res or res.get("status") != "ok":
            return []
        out = []
        for r in res.get("results") or []:
            for rec in r.get("recordings") or []:
                out.append({"acoustid": r.get("id"), "score": r.get("score", 0), "mbid": rec.get("id"),
                            "title": rec.get("title"), "duration": rec.get("duration"),
                            "artists": [a.get("name") for a in rec.get("artists") or []]})
        return out
