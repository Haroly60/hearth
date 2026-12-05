"""EBU R128 integrated loudness via ffmpeg -> ReplayGain 2.0 track gain (reference -18 LUFS)."""

from __future__ import annotations

import re
import subprocess
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from sqlalchemy import select

from ..context import App
from ..db.models import File, Track
from ..library.probe import ffmpeg_bin

_I = re.compile(r"Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+) LUFS")


def measure_lufs(path: Path) -> float | None:
    r = subprocess.run([ffmpeg_bin(), "-nostdin", "-hide_banner", "-i", str(path), "-map", "0:a:0",
                        "-af", "ebur128=framelog=quiet", "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = _I.search(r.stderr)
    return float(m.group(1)) if m else None


def analyze(app: App, workers: int = 4, progress: Callable[[int, int], None] | None = None) -> int:
    with app.db.session() as s:
        rows = s.execute(select(Track.id, File.path_rel).join(File, File.sha256_audio == Track.file_hash)
                         .where(Track.user_id == app.user_id, Track.loudness_lufs.is_(None),
                                Track.deleted.is_(False))).all()
    done = 0

    def one(row):
        return row[0], measure_lufs(app.cfg.lib_root / row[1])

    with ThreadPoolExecutor(workers) as pool:
        for tid, lufs in pool.map(one, rows):
            done += 1
            if lufs is not None and lufs > -70:
                with app.db.session() as s:
                    app.writer(s).update(s.get(Track, tid), loudness_lufs=lufs,
                                         replaygain_track=round(-18.0 - lufs, 2))
            if progress:
                progress(done, len(rows))
    return done
