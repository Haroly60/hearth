// «Поток» (SPEC §10): endless personal wave + «Новые находки» (SPEC §9.3).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Cover } from "../components/Cover";
import { FlowSphere } from "../components/FlowSphere";
import { IPause, IPlay, IWave } from "../components/icons";
import { api } from "../lib/api";
import { useFlow, useFlowSwitch } from "../lib/flow";
import { fmtTime } from "../lib/format";
import { SectionTitle } from "./common";

export function FlowCard({ compact }: { compact?: boolean }) {
  const { loading, active, playing, seedName, toggle } = useFlowSwitch();
  const from = seedName ? ` ${seedName.replace(/^Поток: /, "Волна от «")}${seedName.startsWith("Поток: ") ? "»" : ""}.` : "";
  const hint = loading ? "Собираю…" : playing ? "Остановить «Поток»" : active ? "Продолжить «Поток»" : "Слушать «Поток»";
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={playing}
      title={hint}
      onClick={toggle}
      onKeyDown={(e) => {
        // Enter only: Space stays the global play/pause (both at once toggled twice)
        if (e.key === "Enter") {
          e.preventDefault();
          toggle();
        }
      }}
      className={`group/flow flex cursor-pointer select-none items-center gap-5 border-l-2 border-accent bg-surface-2 px-5 py-5 transition-colors hover:bg-surface-3 ${
        compact ? "" : "mx-6 @max-[700px]:mx-4"
      } ${loading ? "cursor-progress" : ""}`}
    >
      <div className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-transform group-hover/flow:scale-105">
        {playing ? (
          <IPause size={24} />
        ) : (
          <>
            <IWave size={28} className={`transition-opacity group-hover/flow:opacity-0 ${loading ? "animate-pulse" : ""}`} />
            <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover/flow:opacity-100">
              <IPlay size={24} />
            </span>
          </>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="font-display text-xl font-semibold">Поток</div>
        <div className="text-sm text-muted">
          {loading
            ? "Собираю волну…"
            : playing
              ? `Играет.${from} Нажми, чтобы остановить.`
              : active
                ? `На паузе.${from} Нажми, чтобы продолжить.`
                : "Бесконечная волна под тебя: знакомое и новое вперемешку, подстраивается под пропуски и лайки."}
        </div>
      </div>
    </div>
  );
}

const mb = (b?: number) => (b == null ? "—" : `${Math.round(b / 1_048_576)} МБ`);

/** The last ~50 new tracks heard in «Поток»: metadata only; add one later, even when its file is gone. */
function History() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["flow", "history"], queryFn: api.flowHistory, staleTime: 30_000 });
  const [busy, setBusy] = useState<Set<string>>(new Set());
  if (!data?.length) return null;
  const add = async (id: string) => {
    setBusy(new Set([...busy, id]));
    await api.flowHistoryAdd(id).catch(() => {});
    for (const k of ["flow", "tracks", "albums", "ingest"]) qc.invalidateQueries({ queryKey: [k] });
  };
  return (
    <section>
      <SectionTitle aside="новые треки, которые звучали в «Потоке»">Недавно в Потоке</SectionTitle>
      <div className="grid grid-cols-2 gap-x-6 px-4 @max-[900px]:grid-cols-1 @max-[700px]:px-2">
        {data.map((h) => (
          <div key={h.id} className="flex items-center gap-3 rounded-sm px-2 py-1.5 hover:bg-surface-2">
            <Cover hash={h.cover} size={64} px={40} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{h.title}</div>
              <div className="truncate text-xs text-muted">
                {h.artists.join(", ")}
                {h.event === "skip" ? " · пропущен" : ""}
              </div>
            </div>
            {h.state === "library" ? (
              <span className="shrink-0 text-xs text-faint">в библиотеке</span>
            ) : (
              <button
                disabled={busy.has(h.id)}
                onClick={() => void add(h.id)}
                title={h.state === "gone" ? "Файла уже нет в кэше: трек будет найден и скачан заново" : "Перенести из кэша в библиотеку"}
                className="shrink-0 rounded-full bg-surface-3 px-3 py-1 text-xs hover:bg-accent hover:text-accent-fg disabled:opacity-50"
              >
                {busy.has(h.id) ? (h.state === "gone" ? "Ищу…" : "Готово") : "Добавить"}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function Discoveries() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["discover"], queryFn: api.discover, staleTime: 10 * 60_000 });
  const [added, setAdded] = useState<Set<number>>(new Set());
  if (!data?.length) return null;
  return (
    <section>
      <SectionTitle aside="кнопка «Добавить» ищет и скачивает трек в библиотеку">Новые находки</SectionTitle>
      <div className="grid grid-cols-2 gap-x-6 px-4 @max-[900px]:grid-cols-1 @max-[700px]:px-2">
        {data.slice(0, 30).map((d) => (
          <div key={d.deezer_id} className="flex items-center gap-3 rounded-sm px-2 py-1.5 hover:bg-surface-2">
            {d.cover ? <img src={d.cover} alt="" className="h-10 w-10 shrink-0 rounded-[3px] object-cover" /> : <div className="h-10 w-10 shrink-0 rounded-[3px] bg-surface-3" />}
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{d.title}</div>
              <div className="truncate text-xs text-muted" title={d.why.join(", ")}>
                {d.artist} · {d.why[0]}
              </div>
            </div>
            <span className="shrink-0 text-xs tabular-nums text-faint">{fmtTime(d.duration_ms)}</span>
            <button
              disabled={added.has(d.deezer_id)}
              onClick={async () => {
                await api.discoverAdd(d.deezer_id);
                setAdded(new Set([...added, d.deezer_id]));
                qc.invalidateQueries({ queryKey: ["ingest"] });
              }}
              className="shrink-0 rounded-full bg-surface-3 px-3 py-1 text-xs hover:bg-accent hover:text-accent-fg disabled:opacity-50 disabled:hover:bg-surface-3 disabled:hover:text-fg"
            >
              {added.has(d.deezer_id) ? "В очереди" : "Добавить"}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Flow() {
  const { novelty, onlyLiked, setNovelty, setOnlyLiked } = useFlow();
  const { data: st } = useQuery({ queryKey: ["flow"], queryFn: api.flowStatus, refetchInterval: 15_000 });
  const pct = Math.round(novelty * 100);
  return (
    <div className="space-y-8 pb-10 pt-3">
      <div className="px-6 @max-[700px]:px-4">
        <h1 className="font-display text-3xl font-semibold">Поток</h1>
      </div>
      <FlowSphere />
      <div className="mx-6 grid grid-cols-2 gap-6 @max-[800px]:grid-cols-1 @max-[700px]:mx-4">
        <div className="rounded-md bg-surface-2 p-4">
          <div className="flex items-baseline justify-between text-sm">
            <span>Знакомое</span>
            <span className="text-xs text-muted">{pct === 0 ? "только библиотека" : `новое ≈ ${pct}%`}</span>
            <span>Новое</span>
          </div>
          <input type="range" min={0} max={1} step={0.05} value={novelty} onChange={(e) => setNovelty(+e.target.value)} className="mt-2 w-full accent-[var(--h-accent)]" />
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={onlyLiked} onChange={(e) => setOnlyLiked(e.target.checked)} className="accent-[var(--h-accent)]" />
            Только любимое
          </label>
          <p className="mt-2 text-xs text-faint">Применится к следующей порции. Пропуск в первые 30 с уводит от исполнителя, лайк и дослушивание ведут к нему.</p>
        </div>
        <div className="rounded-md bg-surface-2 p-4 text-sm">
          <div className="text-xs text-muted">Предпрослушивание: новые треки, заранее скачанные для «Потока». Не в библиотеке</div>
          <div className="font-display mt-1 text-2xl font-semibold tabular-nums">
            {st?.buffer ?? "—"} <span className="text-base text-muted">из {st?.target ?? 20}</span>
          </div>
          <div className="mt-1 text-xs text-faint">
            {st?.loading ? `Скачивается ещё ${st.loading}. ` : ""}
            Кэш {mb(st?.bytes)} из {mb(st?.limit_bytes)}, лишнее удаляется само. В библиотеку трек попадает только по ♥ или
            «+ в библиотеку»; ранний пропуск убирает его из кэша.
          </div>
          {st?.error && <div className="mt-1 text-xs text-danger">{st.error}</div>}
          <button onClick={() => void api.flowFill()} className="mt-3 rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2">
            Пополнить сейчас
          </button>
        </div>
      </div>
      <History />
      <Discoveries />
    </div>
  );
}
