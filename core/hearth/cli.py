from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

from sqlalchemy import func, select

from .textio import read_text, write_text


def _progress(label: str):
    last = [0.0]

    def p(done: int, total: int) -> None:
        now = time.monotonic()
        if now - last[0] > 0.5 or done == total:
            last[0] = now
            print(f"\r{label}: {done}/{total}", end="" if done < total else "\n", file=sys.stderr, flush=True)

    return p


def cmd_serve(args, app) -> None:
    import uvicorn

    from .api.app import create_app

    uvicorn.run(create_app(app), host=args.host or app.cfg.host, port=args.port or app.cfg.port,
                log_level="info", timeout_graceful_shutdown=2)  # open websockets must not block exit


def cmd_import(args, app) -> None:
    from .library.scanner import scan
    from .metadata.loudness import analyze
    from .metadata.matcher import Matcher

    rep = scan(app, Path(args.path), progress=_progress("scan"))
    print("scan:", rep.summary())
    for path, err in rep.errors[:30]:
        print(f"  ! {path}: {err}")
    if not args.no_match:
        m = Matcher(app).run(progress=_progress("match"))
        print(f"match: auto={m.auto} review={m.review} unmatched={m.unmatched} errors={len(m.errors)}")
        for tid, err in m.errors[:10]:
            print(f"  ! {tid}: {err}")
    if not args.no_analyze:
        n = analyze(app, progress=_progress("loudness"))
        print(f"loudness: {n} analysed")
    cmd_report(args, app)


def cmd_match(args, app) -> None:
    from .metadata.matcher import Matcher

    statuses = tuple(args.status.split(","))
    m = Matcher(app).run(statuses=statuses, progress=_progress("match"))
    print(f"match: auto={m.auto} review={m.review} unmatched={m.unmatched} errors={len(m.errors)}")
    for tid, err in m.errors[:10]:
        print(f"  ! {tid}: {err}")


def cmd_analyze(args, app) -> None:
    from .metadata.loudness import analyze

    print("loudness:", analyze(app, progress=_progress("loudness")))


def cmd_covers(args, app) -> None:
    from .db.models import Album, Track
    from .library.folder_covers import backfill
    from .metadata.matcher import Matcher

    print("folder covers:", backfill(app))
    # albums emptied by earlier matching runs
    with app.db.session() as s:
        ids = [a for a in s.scalars(select(Album.id).where(Album.user_id == app.user_id, Album.deleted.is_(False)))
               if s.scalar(select(Track.id).where(Track.album_id == a, Track.deleted.is_(False)).limit(1)) is None]
        w = app.writer(s)
        for a in ids:
            Matcher._drop_if_empty(s, w, a)
    print("empty albums removed:", len(ids))


def cmd_report(args, app) -> None:
    from .db.models import ImportIssue, Lyrics, Track

    with app.db.session() as s:
        base = (Track.user_id == app.user_id, Track.deleted.is_(False))
        total = s.scalar(select(func.count()).select_from(Track).where(*base))
        st = dict(s.execute(select(Track.match_status, func.count()).where(*base).group_by(Track.match_status)).all())
        lyr = dict(s.execute(select(Lyrics.kind, func.count()).group_by(Lyrics.kind)).all())
        loud = s.scalar(select(func.count()).select_from(Track).where(*base, Track.loudness_lufs.is_not(None)))
        bad = s.execute(select(Track.title, Track.artists_json, Track.match_status, Track.match_confidence,
                               Track.match_note).where(*base, Track.match_status.in_(("review", "unmatched")))
                        .order_by(Track.match_status, Track.match_confidence.desc())).all()
        issues = s.execute(select(ImportIssue.source_path, ImportIssue.stage, ImportIssue.message)).all()
    matched = st.get("auto", 0) + st.get("manual", 0)
    lines = [
        "# Отчёт импорта", "",
        f"Треков: {total}; сопоставлено автоматически/вручную: {matched} ({matched / max(total, 1):.1%})",
        f"Статусы: {json.dumps(st, ensure_ascii=False)}",
        f"Тексты: {json.dumps(lyr, ensure_ascii=False)}; громкость измерена: {loud}",
        f"Ошибки импорта файлов: {len(issues)}", "",
    ]
    if issues:
        lines += ["## Ошибки файлов", *[f"- `{p}` [{stg}]: {m}" for p, stg, m in issues], ""]
    if bad:
        lines.append("## Не сопоставлено / на проверке")
        for title, artists, status, conf, note in bad:
            reasons = (json.loads(note or "{}") or {}).get("reasons") or []
            lines.append(f"- [{status} {conf or 0:.2f}] {', '.join(artists)} — {title}: {'; '.join(reasons) or '—'}")
    text = "\n".join(lines)
    out = app.cfg.data_dir / "reports"
    out.mkdir(exist_ok=True)
    path = out / f"import-{time.strftime('%Y%m%d-%H%M%S')}.md"
    write_text(path, text)
    print("\n".join(lines[:6]))
    print(f"report: {path}")


def cmd_eval(args, app) -> None:
    from .ingest.evaluate import run_eval

    out = Path(args.out) if args.out else Path(__file__).resolve().parents[2] / "eval" / "runs"
    run = run_eval(app, Path(args.playlist), out, limit=args.limit, download=not args.no_download,
                   progress=_progress("eval"))
    for k, v in run["metrics"].items():
        print(f"{k:32} {v}")
    print("report:", run["report"])


def cmd_eval_flow(args, app) -> None:
    from .recs import evaluate, sound

    if args.measure:
        print("measured:", sound.analyze(app, 6))
    print(evaluate.report(app))


def cmd_ingest(args, app) -> None:
    from .ingest.canon import read_exportify
    from .ingest.pipeline import Ingest, new_item

    ing = Ingest(app, on_update=lambda it: print(f"  [{it.status}] {it.query}", file=sys.stderr))
    if args.csv:
        ids = [new_item(app, c.query_text, origin="csv", canon=c) for c in read_exportify(read_text(Path(args.csv)))]
    else:
        ids = [new_item(app, " ".join(args.query))]
    for iid in ids:
        it = ing.run_item(iid)
        print(f"{it.status:10} {it.score if it.score is not None else '-':>5}  {it.query}  {'; '.join(it.reasons_json or [])}")


def cmd_audit(args, app) -> None:
    from .ingest.audit import audit

    print("предложено замен:", audit(app))


def utf8_stdio() -> None:
    """Windows (2026-12-06, owner): stdout to a pipe / app.log is cp1251 there; «Ö/GOAT SYSTEM» (Маленький ярче)
    in a log line raised UnicodeEncodeError and killed the «Слушать целиком» lane — the album never started.
    UTF-8 always, and a character the stream still cannot take is escaped, never raised."""
    for name in ("stdout", "stderr"):  # pythonw with nobody to read it: None, and uvicorn's log fell over it
        if getattr(sys, name) is None:
            setattr(sys, name, open(os.devnull, "w", encoding="utf-8"))  # noqa: SIM115
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="backslashreplace")
        except (AttributeError, ValueError):
            pass


def no_consoles() -> None:
    """Windows: Core that may outlive the window has no console, and every ffmpeg would open one of its own."""
    import subprocess

    init = subprocess.Popen.__init__

    def quiet(self, *a, **k):
        k["creationflags"] = k.get("creationflags", 0) | subprocess.CREATE_NO_WINDOW
        init(self, *a, **k)
    subprocess.Popen.__init__ = quiet


def main(argv: list[str] | None = None) -> None:
    utf8_stdio()
    if sys.platform == "win32":
        no_consoles()
    ap = argparse.ArgumentParser(prog="hearth")
    ap.add_argument("--data-dir", type=Path, default=None, help="override data dir (default: XDG data/hearth)")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("serve", help="run the Core HTTP API")
    sp.add_argument("--host")
    sp.add_argument("--port", type=int)
    sp.set_defaults(fn=cmd_serve)

    lib = sub.add_parser("library").add_subparsers(dest="sub", required=True)
    ip = lib.add_parser("import", help="import a folder (scan + match + loudness)")
    ip.add_argument("path")
    ip.add_argument("--no-match", action="store_true")
    ip.add_argument("--no-analyze", action="store_true")
    ip.set_defaults(fn=cmd_import)
    mp = lib.add_parser("match", help="(re)match tracks against metadata sources")
    mp.add_argument("--status", default="none", help="comma list: none,unmatched,review")
    mp.set_defaults(fn=cmd_match)
    lib.add_parser("analyze", help="measure loudness (ReplayGain)").set_defaults(fn=cmd_analyze)
    lib.add_parser("covers", help="covers from image files next to sources; drop empty albums").set_defaults(fn=cmd_covers)
    lib.add_parser("report", help="write the import report").set_defaults(fn=cmd_report)

    ev = sub.add_parser("eval").add_subparsers(dest="sub", required=True)
    es = ev.add_parser("search", help="run the search over a reference playlist without importing")
    es.add_argument("--playlist", required=True, help="Exportify CSV")
    es.add_argument("--limit", type=int)
    es.add_argument("--no-download", action="store_true", help="metadata only (no audio verification)")
    es.add_argument("--out", help="runs directory (default: <repo>/eval/runs)")
    es.set_defaults(fn=cmd_eval)

    ef = ev.add_parser("flow", help="replay the history: would «Поток» have put what was finished above what was skipped")
    ef.add_argument("--measure", action="store_true", help="measure the sound of the files first")
    ef.set_defaults(fn=cmd_eval_flow)

    ig = sub.add_parser("ingest", help="find and add: text query / Spotify link / ISRC, or --csv")
    ig.add_argument("query", nargs="*")
    ig.add_argument("--csv")
    ig.set_defaults(fn=cmd_ingest)
    lib.add_parser("audit", help="flag clean edits in the library and propose originals").set_defaults(fn=cmd_audit)
    sd = sub.add_parser("sync-diag", help="why tracks with these titles do not reach the other device (read-only)")
    sd.add_argument("titles", nargs="+")
    sd.set_defaults(fn=lambda a, app: __import__("hearth.sync.diag", fromlist=["main"]).main(a, app))

    args = ap.parse_args(argv)
    from .context import App

    if getattr(args, "fn", None) is cmd_serve:  # before the DB is opened (and migrated) by another app version
        from .backup import before_version
        from .config import _default_data_dir

        before_version(Path(args.data_dir) if args.data_dir else _default_data_dir(), None)
    args.fn(args, App(data_dir=args.data_dir))


if __name__ == "__main__":
    main()
