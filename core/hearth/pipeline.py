"""Full import: scan (local) -> match/enrich (network) -> loudness (CPU). Each stage is resumable."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from .context import App
from .library.scanner import scan
from .metadata.loudness import analyze as analyze_loudness
from .metadata.matcher import Matcher


def full_import(app: App, root: Path, match: bool = True, analyze: bool = True,
                progress: Callable[[int, int], None] | None = None,
                log: Callable[[str], None] = lambda _: None) -> dict:
    rep = scan(app, root, progress=progress)
    log(f"scan: {rep.summary()}")
    out: dict = {"scan": rep.summary(), "scan_errors": rep.errors}
    if match:
        m = Matcher(app).run(progress=progress)
        out["match"] = {"auto": m.auto, "review": m.review, "unmatched": m.unmatched, "errors": m.errors}
        log(f"match: auto={m.auto} review={m.review} unmatched={m.unmatched} errors={len(m.errors)}")
    if analyze:
        n = analyze_loudness(app, progress=progress)
        out["loudness"] = n
        log(f"loudness: analysed {n}")
    return out
