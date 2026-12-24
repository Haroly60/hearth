// Настройки → «Программа» in the installed app: version, branch, automatic updates (electron/updater.ts).
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { api } from "../lib/api";
import { useUpdates } from "../lib/updates";

const BRANCHES = [
  ["stable", "Стабильная", "проверенные версии"],
  ["early", "Ранний доступ", "новое раньше всех, для проверки; может что-то сломаться"],
] as const;

export function AppUpdates() {
  const st = useUpdates();
  const [busy, setBusy] = useState(false);
  const u = window.hearth?.updates;
  const beta = useQuery({ queryKey: ["core-settings"], queryFn: api.coreSettings }).data?.beta_tester ?? false;
  if (!st || !u) return null;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const line =
    st.status === "checking"
      ? "Проверяю…"
      : st.status === "none"
        ? "Установлена последняя версия"
        : st.status === "available"
          ? `Вышла версия ${st.latest}${st.manual ? ". Скачай .dmg со страницы выпуска и перетащи Hearth в «Программы» с заменой" : ""}`
          : st.status === "downloading"
            ? `Скачиваю версию ${st.latest ?? ""}${st.percent != null ? `: ${st.percent} %` : "…"}`
            : st.status === "ready"
              ? `Версия ${st.latest} скачана: установится при перезапуске (или когда закроешь программу)`
              : st.status === "error"
                ? `Не удалось проверить: ${st.error}`
                : st.manual
                  ? "Скажет, если вышла новая версия. На macOS она ставится вручную."
                  : "Скачает новую версию, если она вышла. Музыку, библиотеку и настройки не трогает.";
  const btn = "rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";
  return (
    <section className="space-y-4 rounded-md bg-surface-2 p-4">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium">Обновления · версия {st.version}</div>
          <div className={`text-xs ${st.status === "error" ? "text-danger" : st.status === "ready" ? "text-accent" : "text-muted"}`}>{line}</div>
        </div>
        {st.status === "ready" ? (
          <button className="rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg" onClick={() => void u.install()}>
            Перезапустить и обновить
          </button>
        ) : st.status === "available" ? (
          <button disabled={busy} className={btn} onClick={() => run(u.download)}>
            {st.manual ? "Открыть страницу выпуска" : "Скачать"}
          </button>
        ) : (
          <button disabled={busy || st.status === "checking" || st.status === "downloading"} className={btn} onClick={() => run(() => u.check(beta))}>
            Проверить обновления
          </button>
        )}
      </div>
      {st.notes && (st.status === "available" || st.status === "ready") && <div className="max-h-32 overflow-auto whitespace-pre-line text-xs text-muted">{st.notes}</div>}
      {beta && st.experimental && st.status !== "downloading" && st.status !== "ready" && (
        <div data-experimental className="rounded-md bg-surface-3/60 p-3">
          <div className="flex items-center justify-between gap-6">
            <div>
              <div className="text-sm">Экспериментальная версия {st.experimental.version}</div>
              <div className="text-xs text-muted">
                Крупные изменения, которые ещё проверяются: что-то может сломаться. Библиотеку не меняет, вернуться на стабильную можно здесь же.
              </div>
            </div>
            <button disabled={busy} className={`${btn} shrink-0`} onClick={() => run(u.experimental)}>
              {st.manual ? "Открыть страницу" : "Попробовать"}
            </button>
          </div>
          {st.experimental.notes && <div className="mt-2 max-h-32 overflow-auto whitespace-pre-line text-xs text-muted">{st.experimental.notes}</div>}
        </div>
      )}
      {st.onExperimental && st.status !== "downloading" && st.status !== "ready" && (
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Это экспериментальная версия</div>
            <div className="text-xs text-muted">Музыка, библиотека и настройки при возврате останутся.</div>
          </div>
          <button disabled={busy} className={`${btn} shrink-0`} onClick={() => run(u.stable)}>
            Вернуться на стабильную
          </button>
        </div>
      )}
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Ветка</div>
          <div className="text-xs text-muted">
            {BRANCHES.find((b) => b[0] === st.channel)?.[2]}. Назад со «Раннего доступа» — без отката: останется текущая версия, пока стабильная её не догонит
            (база библиотеки уже обновлена под новую).
          </div>
        </div>
        <div className="flex shrink-0 rounded-full bg-surface-3 p-0.5 text-xs">
          {BRANCHES.map(([k, l]) => (
            <button
              key={k}
              disabled={busy}
              onClick={() => run(() => u.prefs({ channel: k }))}
              className={`rounded-full px-3 py-1 ${st.channel === k ? "bg-surface-2 font-medium text-fg" : "text-muted hover:text-fg"}`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      <label className="flex cursor-pointer items-center justify-between gap-6">
        <div>
          <div className="text-sm">{st.manual ? "Проверять обновления автоматически" : "Скачивать обновления сами"}</div>
          <div className="text-xs text-muted">
            {st.manual ? "Проверка при запуске и каждые 4 часа." : "Проверка при запуске и каждые 4 часа; скачанное ставится, когда закроешь программу — музыку не прервёт."}
          </div>
        </div>
        <input type="checkbox" className="h-4 w-4" checked={st.auto} onChange={(e) => void run(() => u.prefs({ auto: e.target.checked }))} />
      </label>
    </section>
  );
}
