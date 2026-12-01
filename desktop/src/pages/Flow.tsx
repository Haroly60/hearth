// «Поток» (SPEC §10): endless personal wave + «Новые находки» (SPEC §9.3).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { IPlay, IWave } from "../components/icons";
import { api } from "../lib/api";
import { useFlow } from "../lib/flow";
import { fmtTime } from "../lib/format";
import { usePlayer } from "../player/store";
import { SectionTitle } from "./common";

export function FlowCard({ compact }: { compact?: boolean }) {
  const { start, loading } = useFlow();
  const playing = usePlayer((s) => s.context?.source === "wave" && s.playing);
  return (
    <div className={`flex items-center gap-5 border-l-2 border-accent bg-surface-2 px-5 py-5 ${compact ? "" : "mx-6 @max-[700px]:mx-4"}`}>
      <button
        disabled={loading}
        onClick={() => void start()}
        title={loading ? "Собираю…" : playing ? "Начать заново" : "Слушать «Поток»"}
        className="group/flow relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-transform hover:scale-105 disabled:opacity-60"
      >
        <IWave size={28} className={`transition-opacity group-hover/flow:opacity-0 ${loading ? "animate-pulse" : ""}`} />
        <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover/flow:opacity-100">
          <IPlay size={24} />
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <div className="font-display text-xl font-semibold">Поток</div>
        <div className="text-sm text-muted">
          {loading ? "Собираю волну…" : playing ? "Играет. Нажми на значок, чтобы начать заново." : "Бесконечная волна под тебя: знакомое и новое вперемешку, подстраивается под пропуски и лайки."}
        </div>
      </div>
    </div>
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
      <FlowCard />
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
          <p className="mt-2 text-xs text-faint">Применится к следующей порции. Пропуск в первые 30 с уводит от исполнителя, лайк и дослушивание — к нему.</p>
        </div>
        <div className="rounded-md bg-surface-2 p-4 text-sm">
          <div className="text-xs text-muted">Предпрослушивание — новые треки, уже скачанные для «Потока»</div>
          <div className="font-display mt-1 text-2xl font-semibold tabular-nums">
            {st?.buffer ?? "—"} <span className="text-base text-muted">из {st?.target ?? 50}</span>
          </div>
          <div className="mt-1 text-xs text-faint">
            {st?.loading ? `скачивается ещё ${st.loading}. ` : ""}
            {st?.filling_here ? "Пополняет этот компьютер." : "Пополняет главный компьютер."} Лайк или дослушивание переносит трек в библиотеку,
            ранний пропуск — удаляет.
          </div>
          {st?.error && <div className="mt-1 text-xs text-danger">{st.error}</div>}
          <button onClick={() => void api.flowFill()} className="mt-3 rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2">
            Пополнить сейчас
          </button>
        </div>
      </div>
      <Discoveries />
    </div>
  );
}
