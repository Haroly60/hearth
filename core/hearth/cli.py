from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from sqlalchemy import func, select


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
                log_level="info")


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
    path.write_text(text)
    print("\n".join(lines[:6]))
    print(f"report: {path}")


def cmd_eval(args, app) -> None:
    print("eval search: появится на этапе M5 (ingest).", file=sys.stderr)
    sys.exit(2)


def main(argv: list[str] | None = None) -> None:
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
    lib.add_parser("report", help="write the import report").set_defaults(fn=cmd_report)

    ev = sub.add_parser("eval").add_subparsers(dest="sub", required=True)
    es = ev.add_parser("search")
    es.add_argument("--playlist")
    es.set_defaults(fn=cmd_eval)

    args = ap.parse_args(argv)
    from .context import App

    args.fn(args, App(data_dir=args.data_dir))


if __name__ == "__main__":
    main()
