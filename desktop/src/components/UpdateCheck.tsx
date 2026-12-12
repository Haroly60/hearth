// «Проверить обновления» (= git pull in the project folder), then restart.
import { useState } from "react";

import { api } from "../lib/api";

type Check = Awaited<ReturnType<typeof api.updateCheck>>;

export function UpdateCheck() {
  const [st, setSt] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(String((e as Error).message).replace(/^[A-Z]+ \S+: \d+ /, "").replace(/^\{"detail":"(.*)"\}$/, "$1"));
    } finally {
      setBusy(false);
    }
  };
  const [updated, setUpdated] = useState(false);
  const restart = async () => {
    const ok = await window.hearth?.restart?.();
    if (!ok) setMsg("Перезапусти программу вручную (режим разработки: make dev).");
    else setMsg("Перезапускаю… Если обновились компоненты, первый запуск займёт до минуты.");
  };
  const apply = async (andRestart: boolean) => {
    const r = await api.updateApply();
    if (!r.updated) {
      setMsg("Нечего обновлять.");
      return;
    }
    setUpdated(true);
    setMsg(`Обновлено (${r.files} файлов)${r.deps_changed.length ? ", зависимости доустановятся при запуске" : ""}.`);
    if (andRestart) await restart();
  };
  const btn = "rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";
  return (
    <section className="rounded-md bg-surface-2 p-4">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium">Обновления программы</div>
          <div className="text-xs text-muted">
            {st ? (st.behind ? `Доступно изменений: ${st.behind}` : "Установлена последняя версия") : "Скачает новую версию Hearth, если она вышла. Музыку, библиотеку и настройки не трогает."}
            {st && <span className="text-faint"> · сейчас {st.current}</span>}
          </div>
        </div>
        <button disabled={busy} className={btn} onClick={() => run(async () => setSt(await api.updateCheck()))}>
          {busy && !st ? "Проверяю…" : "Проверить обновления"}
        </button>
        {!!st?.behind && !msg && (
          <>
            <button disabled={busy} className={btn} onClick={() => run(() => apply(false))} title="Скачать обновление, перезапустить потом">
              Только обновить
            </button>
            <button
              disabled={busy}
              className="rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50"
              onClick={() => run(() => apply(true))}
              title="Скачать обновление и сразу перезапустить программу (зависимости и интерфейс соберутся при запуске)"
            >
              {busy ? "Обновляю…" : "Обновить и перезапустить"}
            </button>
          </>
        )}
        {updated && (
          <button
            disabled={busy}
            className="rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50"
            onClick={() => run(restart)}
          >
            Перезапустить
          </button>
        )}
      </div>
      {!!st?.changes.length && !msg && (
        <ul className="mt-2 space-y-0.5 text-xs text-muted">
          {st.changes.map((c) => (
            <li key={c.hash} className="truncate">
              <span className="text-faint">{c.date}</span> {c.subject}
            </li>
          ))}
        </ul>
      )}
      {!!st?.dirty.length && !msg && (
        <div className="mt-2 text-xs text-danger">
          В папке программы есть изменённые файлы ({st.dirty.slice(0, 3).join(", ")}
          {st.dirty.length > 3 ? "…" : ""}) — обновление может не пройти.
        </div>
      )}
      {msg && <div className="mt-2 text-sm text-accent">{msg}</div>}
      {err && <div className="mt-2 text-xs text-danger">{err}</div>}
    </section>
  );
}
