"""`hearth eval search --playlist spotify.csv` (SPEC §6.6): run the search over a reference playlist
WITHOUT adding anything to the library, and report found / correct / clean / cut-feat / duration,
precision and recall. Runs are saved to eval/runs/ so weight changes can be compared."""

from __future__ import annotations

import json
import shutil
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

from ..context import App
from .canon import read_exportify
from .pipeline import Ingest
from .scoring import AUTO, REVIEW, WEIGHTS


def _truth(fp: float | None) -> str:
    if fp is None:
        return "unknown"
    return "same" if fp >= 0.72 else "different" if fp < 0.62 else "unclear"


def run_eval(app: App, csv_path: Path, out_dir: Path, limit: int | None = None, download: bool = True,
             progress: Callable[[int, int], None] = lambda *_: None) -> dict:
    canons = read_exportify(csv_path.read_text(encoding="utf-8"))[:limit]
    ing = Ingest(app)
    rows = []
    work = Path(tempfile.mkdtemp(prefix="hearth-eval-"))
    try:
        for i, canon in enumerate(canons):
            progress(i, len(canons))
            t0 = time.monotonic()
            try:
                canon = ing.complete(canon)
                out = ing.find(canon, work / str(i), download=download)
                err = None
            except Exception as e:
                out, err = None, repr(e)
            sc = out.score if out else None
            fp = out.evidence.fingerprint_sim if out and out.evidence else None
            verdict = "error" if err else ("not_found" if not sc or sc.value < REVIEW else "auto" if sc.value >= AUTO else "review")
            best = out.best if out else None
            reasons = sc.reasons if sc else []
            rows.append({
                "query": canon.query_text, "isrc": canon.isrc, "explicit": canon.explicit,
                "duration_ms": canon.duration_ms, "verdict": verdict, "score": round(sc.value, 3) if sc else None,
                "signals": sc.signals if sc else {}, "reasons": reasons, "fingerprint": fp, "truth": _truth(fp),
                "source": best.source if best else None, "candidate": f"{', '.join(best.artists)} - {best.title}" if best else None,
                "cand_duration_ms": (out.evidence.duration_ms if out and out.evidence else best.duration_ms) if best else None,
                "clean_flag": any("clean" in r for r in reasons), "cut_feat": any("не хватает исполнителей" in r for r in reasons),
                "seconds": round(time.monotonic() - t0, 1), "error": err,
            })
            shutil.rmtree(work / str(i), ignore_errors=True)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    progress(len(canons), len(canons))

    n = len(rows)
    auto = [r for r in rows if r["verdict"] == "auto"]
    known = [r for r in auto if r["truth"] in ("same", "different")]
    wrong = [r for r in auto if r["truth"] == "different" or r["clean_flag"] or r["cut_feat"]]
    metrics = {
        "tracks": n,
        "auto": len(auto),
        "review": sum(r["verdict"] == "review" for r in rows),
        "not_found": sum(r["verdict"] == "not_found" for r in rows),
        "errors": sum(r["verdict"] == "error" for r in rows),
        "recall_auto": round(len(auto) / n, 3) if n else 0,
        "precision_auto": round(1 - len(wrong) / len(auto), 3) if auto else None,
        "precision_verified": round(sum(r["truth"] == "same" for r in known) / len(known), 3) if known else None,
        "false_positive_clean_or_cut": sum(r["clean_flag"] or r["cut_feat"] for r in auto),
        "fingerprint_checked": sum(r["fingerprint"] is not None for r in rows),
    }
    run = {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "playlist": str(csv_path), "download": download,
           "weights": WEIGHTS, "metrics": metrics, "rows": rows}
    out_dir.mkdir(parents=True, exist_ok=True)
    prev = sorted(out_dir.glob("search-*.json"))
    stamp = time.strftime("%Y%m%d-%H%M%S")
    (out_dir / f"search-{stamp}.json").write_text(json.dumps(run, ensure_ascii=False, indent=1))
    md = report_md(run, json.loads(prev[-1].read_text()) if prev else None)
    (out_dir / f"search-{stamp}.md").write_text(md)
    run["report"] = str(out_dir / f"search-{stamp}.md")
    return run


def report_md(run: dict, prev: dict | None) -> str:
    m = run["metrics"]
    L = [f"# Прогон поиска {run['at']}", "", f"Плейлист: `{run['playlist']}` · скачивание: {'да' if run['download'] else 'нет'}", "",
         "| метрика | значение |" + (" прошлый |" if prev else ""), "|---|---|" + ("---|" if prev else "")]
    for k, v in m.items():
        L.append(f"| {k} | {v} |" + (f" {prev['metrics'].get(k)} |" if prev else ""))
    L += ["", "Цель M5: recall_auto ≥ 0.90, false_positive_clean_or_cut = 0.", ""]
    if prev:
        before = {r["query"]: r["verdict"] for r in prev["rows"]}
        changed = [(r["query"], before.get(r["query"]), r["verdict"]) for r in run["rows"] if before.get(r["query"]) not in (None, r["verdict"])]
        L += ["## Изменения относительно прошлого прогона", *(f"- {q}: {a} → {b}" for q, a, b in changed), "" if changed else "- нет", ""]
    L.append("## Разбор")
    for r in run["rows"]:
        if r["verdict"] == "auto" and r["truth"] != "different":
            continue
        L.append(f"- **{r['verdict']}** {r['query']} → {r['candidate'] or '—'} ({r['source'] or '—'}, {r['score']}, "
                 f"отпечаток {r['fingerprint'] if r['fingerprint'] is not None else '—'}): {'; '.join(r['reasons']) or r['error'] or ''}")
    return "\n".join(L) + "\n"
