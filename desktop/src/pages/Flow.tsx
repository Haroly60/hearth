// «Поток» (SPEC §10): endless personal wave + «Новые находки» (SPEC §9.3).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { Cover } from "../components/Cover";
import { FlowDots } from "../components/FlowDots";
import { FlowSphere, sphereDiameter } from "../components/FlowSphere";
import { IPause, IPlay, IWave } from "../components/icons";
import { Slider } from "../components/Slider";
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

/** What the listener needs at a glance: a short state line, and «Повторить» when the refill failed.
 * The numbers, the cache and the raw error live in «Подробности» (closed by default). */
function FlowState({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  const qc = useQueryClient();
  const { data: st } = useQuery({ queryKey: ["flow"], queryFn: api.flowStatus, refetchInterval: 15_000 });
  const fill = async () => {
    await api.flowFill().catch(() => {});
    setTimeout(() => qc.invalidateQueries({ queryKey: ["flow"] }), 1500);
  };
  return (
    <div className="mt-3 text-xs">
      {st?.error ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-fg">{st.error}{st.retry_in ? ` через ${Math.max(1, Math.round(st.retry_in / 60))} мин.` : "."}</span>
          <button onClick={() => void fill()} className="rounded-full bg-surface-3 px-3 py-1 hover:bg-accent hover:text-accent-fg">
            Повторить
          </button>
        </div>
      ) : st?.loading ? (
        <div className="text-muted">Готовлю новые треки…</div>
      ) : null}
      <details
        className="group mt-2"
        open={open}
        onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary className="w-fit cursor-pointer list-none text-faint hover:text-muted">
          Подробности <span className="inline-block transition-transform group-open:rotate-180">▾</span>
        </summary>
        <div className="mt-2 space-y-1 rounded-md bg-surface-2 p-3 text-muted">
          <div>
            Новых треков в запасе: <span className="tabular-nums text-fg">{st?.buffer ?? "—"}</span> из {st?.target ?? 20}
            {st?.loading ? `, скачивается ещё ${st.loading}` : ""}
          </div>
          <div>
            Кэш {mb(st?.bytes)} из {mb(st?.limit_bytes)}, лишнее удаляется само.
          </div>
          <div>В библиотеку — только по ♥ или «+ в библиотеку».</div>
          {st?.error_detail && <div className="break-all font-mono text-xs text-danger">{st.error_detail}</div>}
          <button onClick={() => void fill()} className="mt-1 rounded-full bg-surface-3 px-3 py-1 hover:bg-accent hover:text-accent-fg">
            Пополнить сейчас
          </button>
        </div>
      </details>
    </div>
  );
}

const HEADER_PX = 48; // the sticky top bar of <main>
const PANEL_PX = 320; // the side panel with the controls
const SIDE_GAP = 32;

/** Visible size of the page's scroll area: the sphere fills its height (down to «Недавно в Потоке»). */
function useViewport(ref: React.RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const main = ref.current?.closest("main");
    if (!main) return;
    const ro = new ResizeObserver(() => setSize({ w: main.clientWidth, h: main.clientHeight - HEADER_PX }));
    ro.observe(main);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** In the side panel a click on its empty space folds / unfolds «Подробности» (controls keep their clicks). */
function FlowControls({ panel }: { panel?: boolean }) {
  const { novelty, onlyLiked, setNovelty, setOnlyLiked } = useFlow();
  const [open, setOpen] = useState(false);
  const pct = Math.round(novelty * 100);
  return (
    <div
      className={panel ? "cursor-pointer p-4" : ""}
      onClick={(e) => {
        if (!panel || (e.target as HTMLElement).closest("button, input, label, summary, a, select, details > div")) return;
        setOpen(!open);
      }}
    >
      <div className="flex items-center gap-3 text-sm">
        <span className="text-muted">Знакомое</span>
        <Slider className="flex-1" min={0} max={1} step={0.05} value={novelty} onChange={setNovelty} />
        <span className="text-muted">Новое</span>
      </div>
      <div className="mt-3 flex items-center justify-between text-sm">
        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" checked={onlyLiked} onChange={(e) => setOnlyLiked(e.target.checked)} className="accent-[var(--h-accent)]" />
          Только любимое
        </label>
        <span className="text-xs text-muted">{pct === 0 ? "только библиотека" : `новое ≈ ${pct}%`}</span>
      </div>
      <FlowState open={open} setOpen={setOpen} />
    </div>
  );
}

export function Flow() {
  const { playing } = useFlowSwitch();
  const root = useRef<HTMLDivElement>(null);
  const { w, h } = useViewport(root);
  // The sphere always fills the visible height. The controls sit at the right: next to a centred sphere
  // when it leaves room; otherwise the sphere moves left into the space beside the panel (sidebar + queue
  // open). Only a really narrow page puts them under the sphere.
  const H = Math.max(420, h);
  const centred = w > 0 && (w - sphereDiameter(w, H)) / 2 >= PANEL_PX + SIDE_GAP * 2;
  const leftW = w - PANEL_PX - SIDE_GAP * 2;
  const stacked = w > 0 && !centred && leftW < 460;
  const boxW = centred || stacked ? w : leftW;
  const heroH = stacked ? Math.max(400, h - 170) : H;
  return (
    <div ref={root} className="space-y-8 pb-10">
      {/* no page title: the sphere and its label say «Поток» */}
      <div>
        <div className="relative" style={{ height: heroH }}>
          <FlowDots playing={playing} sphereX={boxW / 2} sphereD={sphereDiameter(boxW || 1, heroH)} />
          <div className="absolute inset-y-0 left-0" style={{ width: boxW || "100%" }}>
            <FlowSphere />
          </div>
          {!stacked && (
            <div className="absolute bottom-6 rounded-lg bg-surface/85 shadow-lg backdrop-blur" style={{ right: SIDE_GAP, width: PANEL_PX }}>
              <FlowControls panel />
            </div>
          )}
        </div>
        {stacked && (
          <div className="mx-auto w-[420px] max-w-[calc(100%-2rem)]">
            <FlowControls />
          </div>
        )}
      </div>
      <History />
      <Discoveries />
    </div>
  );
}
