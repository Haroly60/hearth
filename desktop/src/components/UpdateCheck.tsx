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
  const btn = "rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";
  return (
    <section className="rounded-md bg-surface-2 p-4">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium">Обновления программы</div>
          <div className="text-xs text-muted">
            {st ? (st.behind ? `Доступно изменений: ${st.behind}` : "Установлена последняя версия") : "Проверка = git pull в папке программы."}
            {st && <span className="text-faint"> · сейчас {st.current}</span>}
          </div>
        </div>
        <button disabled={busy} className={btn} onClick={() => run(async () => setSt(await api.updateCheck()))}>
          {busy && !st ? "Проверяю…" : "Проверить обновления"}
        </button>
        {!!st?.behind && !msg && (
          <button
            disabled={busy}
            className="rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50"
            onClick={() =>
              run(async () => {
                const r = await api.updateApply();
                setMsg(
                  r.updated
                    ? `Обновлено (${r.files} файлов). Перезапусти программу${r.deps_changed.length ? " — зависимости доустановятся при запуске" : ""}.`
                    : "Нечего обновлять.",
                );
              })
            }
          >
            Обновить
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
