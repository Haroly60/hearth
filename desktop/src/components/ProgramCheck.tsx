// Настройки → «Программа» → «Проверка программы» (owner 2026-12-07): are the program's files as published, do the
// animations run. «Восстановить» puts the files back (Core: api/update.py, a copy of the edits is kept).
import { useState } from "react";

import { api } from "../lib/api";
import { systemStill, useMotion } from "../lib/motion";

/** frames the window really draws, per second */
const measureFps = () =>
  new Promise<number>((done) => {
    let n = 0;
    const t0 = performance.now();
    let raf = 0;
    const f = () => {
      n++;
      raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    setTimeout(() => {
      cancelAnimationFrame(raf);
      done(Math.round((n * 1000) / (performance.now() - t0)));
    }, 1200);
  });

const gpuName = () => {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    const name = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  } catch {
    return null;
  }
};

const clean = (e: unknown) => String((e as Error).message).replace(/^[A-Z]+ \S+: \d+ /, "").replace(/^\{"detail":"(.*)"\}$/, "$1").replace(/\\n/g, ". ");

interface Report {
  files: { problems: { text: string; files: string[] }[]; current: string } | null;
  filesError: string | null;
  fps: number;
  gpu: string | null;
  still: boolean;
  system: boolean;
}

export function ProgramCheck() {
  const [r, setR] = useState<Report | null>(null);
  const [busy, setBusy] = useState<"check" | "repair" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const check = async () => {
    setBusy("check");
    setMsg(null);
    setCopied(false);
    let files: Report["files"] = null;
    let filesError: string | null = null;
    const fps = measureFps();
    // the installed app: its files are the installer's (no git checkout to compare with)
    if (window.hearth?.packaged) files = { problems: [], current: window.hearth.packaged };
    else
      try {
        files = await api.updateVerify();
      } catch (e) {
        filesError = clean(e);
      }
    setR({ files, filesError, fps: await fps, gpu: gpuName(), still: useMotion.getState().still, system: systemStill() });
    setBusy(null);
  };
  const repair = async () => {
    const list = (r?.files?.problems ?? []).map((p) => `• ${p.text}${p.files.length ? ` (${p.files.slice(0, 4).join(", ")}${p.files.length > 4 ? "…" : ""})` : ""}`).join("\n");
    if (!confirm(`Вернуть файлы программы к последней опубликованной версии?\n\n${list}\n\nКопия изменений сохранится. Музыка, библиотека и настройки не изменятся. Hearth перезапустится.`)) return;
    setBusy("repair");
    try {
      const x = await api.updateRepair();
      const ok = await window.hearth?.restart?.();
      setMsg(`Файлы восстановлены${x.backup ? `, копия изменений: ${x.backup}` : ""}. ${ok ? "Перезапускаю, это может занять пару минут…" : "Перезапусти Hearth."}`);
    } catch (e) {
      setMsg(`Не получилось: ${clean(e)}`);
    } finally {
      setBusy(null);
    }
  };
  const soft = /swiftshader|llvmpipe|basic render/i.test(r?.gpu ?? "");
  const lines: { ok: boolean; text: string; more?: string }[] = r
    ? [
        ...(r.files
          ? r.files.problems.length
            ? r.files.problems.map((p) => ({ ok: false, text: `Файлы: ${p.text}`, more: p.files.join("\n") }))
            : [{ ok: true, text: "Файлы программы целы" }]
          : [{ ok: false, text: `Файлы: ${r.filesError}` }]),
        r.still
          ? { ok: false, text: r.system ? "Анимации выключены в настройках системы (включить в Hearth: «Оформление» → «Анимации»)" : "Анимации выключены в Hearth («Оформление» → «Анимации»)" }
          : { ok: true, text: "Анимации включены" },
        { ok: r.fps >= 25, text: `Окно рисует ${r.fps} кадров в секунду` },
        { ok: !soft && !!r.gpu, text: soft || !r.gpu ? `Видеокарта не используется: ${r.gpu ?? "нет WebGL"}. Обнови драйвер` : `Видеокарта: ${r.gpu}` },
      ]
    : [];
  const btn = "shrink-0 rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";
  return (
    <div data-program-check>
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Проверка программы</div>
          <div className="text-xs text-muted">Если что-то не работает: целы ли файлы Hearth, идут ли анимации. Музыку и библиотеку проверка не трогает.</div>
        </div>
        <button className={btn} disabled={!!busy} onClick={() => void check()}>
          {busy === "check" ? "Проверяю…" : "Проверить"}
        </button>
      </div>
      {r && (
        <div className="mt-3 space-y-1.5 rounded-md bg-surface-2 p-3 text-xs">
          {lines.map((l) => (
            <div key={l.text} className="flex gap-2" title={l.more}>
              <span className={l.ok ? "text-accent" : "text-danger"}>{l.ok ? "✓" : "!"}</span>
              <span className={`min-w-0 break-words ${l.ok ? "text-muted" : ""}`}>{l.text}</span>
            </div>
          ))}
          <div className="flex flex-wrap gap-2 pt-1.5">
            {!!r.files?.problems.length && (
              <button className="rounded-full bg-accent px-4 py-1.5 font-semibold text-accent-fg disabled:opacity-50" disabled={!!busy} onClick={() => void repair()}>
                {busy === "repair" ? "Восстанавливаю…" : "Восстановить файлы"}
              </button>
            )}
            <button
              className={btn}
              onClick={() => {
                const text = [`Hearth ${r.files?.current ?? ""}`, navigator.userAgent, ...lines.map((l) => `${l.ok ? "ok" : "!!"} ${l.text}${l.more ? `\n   ${l.more.replace(/\n/g, "\n   ")}` : ""}`)].join("\n");
                void navigator.clipboard.writeText(text).then(() => setCopied(true));
              }}
            >
              {copied ? "Скопировано" : "Скопировать отчёт"}
            </button>
          </div>
        </div>
      )}
      {msg && <div className="mt-2 text-xs text-accent">{msg}</div>}
    </div>
  );
}
