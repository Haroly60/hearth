// «Поток» (SPEC §10): endless personal wave + «Новые находки» (SPEC §9.3).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { Cover } from "../components/Cover";
import { DOTCOVER } from "../components/flow/dotcover";
import { FlowDots } from "../components/flow/FlowDots";
import { type Amount, FlowStage, labelAt, type SceneName, type StageLook } from "../components/flow/FlowStage";
import { stageDiameter } from "../components/flow/scene";
import { SPHERE } from "../components/flow/sphere";
import { OptField, OptList } from "../components/LayoutEditor";
import { type Item, liveOpts, opt, useLayout, useZoneRows } from "../lib/layout";
import { explainStill } from "../lib/motion";
import { useTrackStats, useTracks } from "../lib/queries";
import { usePlayer } from "../player/store";
import { IPause, IPlay, IWave } from "../components/icons";
import { Slider } from "../components/Slider";
import { ZoneRows } from "../components/ZoneRows";
import { api } from "../lib/api";
import { pickStart, useFlow, useFlowSwitch } from "../lib/flow";
import { useFlowNote } from "../lib/flownote";
import { fmtTime } from "../lib/format";
import { useToast } from "../lib/toast";
import { SectionTitle } from "./common";

export function FlowCard({ compact }: { compact?: boolean }) {
  const { loading, active, playing, seedName, toggle } = useFlowSwitch();
  const note = useFlowNote();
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
          {note ??
            (playing
              ? `Играет.${from} Нажми, чтобы остановить.`
              : active
                ? `На паузе.${from} Нажми, чтобы продолжить.`
                : "Бесконечная волна под тебя: знакомое и новое вперемешку, подстраивается под пропуски и лайки.")}
        </div>
      </div>
    </div>
  );
}

const mb = (b?: number) => (b == null ? "—" : `${Math.round(b / 1_048_576)} МБ`);

/** The last ~50 new tracks heard in «Поток»: metadata only; add one later, even when its file is gone. */
export function History({ limit = 50 }: { limit?: number }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["flow", "history"], queryFn: api.flowHistory, staleTime: 30_000 });
  const [busy, setBusy] = useState<Set<string>>(new Set());
  if (!data?.length) return null;
  const add = async (id: string) => {
    setBusy((b) => new Set([...b, id]));
    try {
      await api.flowHistoryAdd(id);
    } catch {
      setBusy((b) => new Set([...b].filter((x) => x !== id)));
      useToast.getState().show({ text: "Не получилось добавить трек", action: { label: "Повторить", run: () => void add(id) } });
      return;
    }
    for (const k of ["flow", "tracks", "albums", "ingest"]) qc.invalidateQueries({ queryKey: [k] });
  };
  return (
    <section>
      <SectionTitle aside="новые треки, которые звучали в «Потоке»">Недавно в Потоке</SectionTitle>
      <div className="grid grid-cols-2 gap-x-6 px-4 @max-[900px]:grid-cols-1 @max-[700px]:px-2">
        {data.slice(0, limit).map((h) => (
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

export function Discoveries({ limit = 30 }: { limit?: number }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["discover"], queryFn: api.discover, staleTime: 10 * 60_000 });
  const [added, setAdded] = useState<Set<number>>(new Set());
  if (!data?.length) return null;
  const add = async (id: number) => {
    setAdded((a) => new Set([...a, id]));
    try {
      await api.discoverAdd(id);
      qc.invalidateQueries({ queryKey: ["ingest"] });
    } catch {
      setAdded((a) => new Set([...a].filter((x) => x !== id)));
      useToast.getState().show({ text: "Не получилось добавить трек", action: { label: "Повторить", run: () => void add(id) } });
    }
  };
  return (
    <section>
      <SectionTitle aside="кнопка «Добавить» ищет и скачивает трек в библиотеку">Новые находки</SectionTitle>
      <div className="grid grid-cols-2 gap-x-6 px-4 @max-[900px]:grid-cols-1 @max-[700px]:px-2">
        {data.slice(0, limit).map((d) => (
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
              onClick={() => void add(d.deezer_id)}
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

const VIEWS: [SceneName, string, string][] = [
  ["sphere", "Шар", "Стеклянный шар с туманом, обложки вокруг него"],
  ["wave", "Волна", "Море из точек до горизонта (проба)"],
  ["cover", "Обложка", "Обложка того, что играет, из точек (проба)"],
];

/** the look of this page, right here (the same options as Настройки → «Расположение» → «Поток») */
function FlowLook() {
  const hero = useLayout((s) => s.zones.flow.find((i) => i.id === "hero"));
  const setOpt = useLayout((s) => s.setOpt);
  const patch = useLayout((s) => s.patch);
  if (!hero) return null;
  const view = opt<string>("flow", hero, "view");
  const { view: _v, waves: _w, ...tuned } = hero.opts ?? {};
  return (
    <div data-flow-look className="mt-2 space-y-2 rounded-md bg-surface-2 p-3 text-fg">
      <div className="flex rounded-full bg-surface-3 p-0.5" role="radiogroup" aria-label="Вид">
        {VIEWS.map(([k, label, title]) => (
          <button
            key={k}
            role="radio"
            aria-checked={view === k}
            title={title}
            onClick={() => setOpt("flow", "hero", "view", k)}
            className={`flex-1 rounded-full px-2 py-1 transition-colors ${view === k ? "bg-accent text-accent-fg" : "text-muted hover:text-fg"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <OptList
        opts={liveOpts("flow", hero).filter((o) => o.key !== "view" && o.key !== "waves")}
        field={(o) => <OptField key={o.key} o={o} value={opt("flow", hero, o.key)} onChange={(v) => setOpt("flow", "hero", o.key, v)} />}
      />
      {Object.keys(tuned).length > 0 && (
        <button
          onClick={() => patch("flow", "hero", { opts: Object.fromEntries(Object.entries(hero.opts ?? {}).filter(([k]) => k === "view" || k === "waves")) })}
          className="text-faint hover:text-fg"
        >
          Вернуть как было
        </button>
      )}
    </div>
  );
}

/** The line under the slider: «Подробности» and the share of new tracks on one level, a «Повторить» there when
 * the refill failed. Nothing in it appears / disappears on the 15 s status poll — the panel is anchored at the
 * bottom, so a line that came and went (2026-12-04) made the whole block jump up and down. */
function FlowState({ pct }: { pct: number }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<"look" | "more" | null>(null);
  const { data: st } = useQuery({ queryKey: ["flow"], queryFn: api.flowStatus, refetchInterval: 15_000 });
  const fill = async () => {
    try {
      await api.flowFill();
      useToast.getState().show({ text: "Ищу новые треки для «Потока»" }, 4000);
    } catch {
      useToast.getState().show({ text: "Не получилось пополнить «Поток»: Hearth не отвечает", action: { label: "Повторить", run: () => void fill() } });
    }
    setTimeout(() => qc.invalidateQueries({ queryKey: ["flow"] }), 1500);
  };
  const err = st?.error ? `${st.error}${st.retry_in ? ` через ${Math.max(1, Math.round(st.retry_in / 60))} мин.` : "."}` : null;
  return (
    <div className="mt-3 text-xs">
      <div className="flex h-6 items-center gap-3">
        {(
          [
            ["look", "Вид"],
            ["more", "Подробности"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} onClick={() => setOpen(open === k ? null : k)} aria-expanded={open === k} className={open === k ? "text-fg" : "text-faint hover:text-muted"}>
            {label} <span className={`inline-block transition-transform ${open === k ? "rotate-180" : ""}`}>▾</span>
          </button>
        ))}
        <span className="flex-1" />
        {err && (
          <button onClick={() => void fill()} title={err} className="rounded-full bg-surface-3 px-2.5 py-0.5 text-fg hover:bg-accent hover:text-accent-fg">
            Повторить
          </button>
        )}
        <span className="text-muted">{pct === 0 ? "только библиотека" : `новое ≈ ${pct}%`}</span>
      </div>
      {open === "look" && <FlowLook />}
      {open === "more" && (
        <div className="mt-2 space-y-1 rounded-md bg-surface-2 p-3 text-muted">
          {err && <div className="text-fg">{err}</div>}
          <div>
            Новых треков в запасе: <span className="tabular-nums text-fg">{st?.buffer ?? "—"}</span> из {st?.target ?? 20}
            {st?.loading ? `, скачивается ещё ${st.loading}` : ""}
          </div>
          <div>
            Кэш {mb(st?.bytes)} из {mb(st?.limit_bytes)}, лишнее удаляется само.
          </div>
          <div>Новое подбирается вокруг того, что сейчас звучит в «Потоке»; пока подходящего нет — играет знакомое.</div>
          <div>В библиотеку — только по ♥ или «+ в библиотеку».</div>
          {st?.error_detail && <div className="break-all font-mono text-xs text-danger">{st.error_detail}</div>}
          <button onClick={() => void fill()} className="mt-1 rounded-full bg-surface-3 px-3 py-1 hover:bg-accent hover:text-accent-fg">
            Пополнить сейчас
          </button>
        </div>
      )}
    </div>
  );
}

const HEADER_PX = 48; // the sticky top bar of <main>
const PANEL_PX = 320; // the side panel with the controls
const SIDE_GAP = 32;
const PANEL_H = 96; // the panel folded (slider + «Подробности»)
const WAVES_H = 106; // …and the wave buttons over it (three lines)

/** The block's width, and the height from its top to the bottom of the window (what is over it on the page counts:
 * «Поиск» + «Поток» on «Главная» fit on one screen). Far down the page it gets a whole screen of its own. */
function useRoom(ref: React.RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    const main = el?.closest("main");
    if (!el || !main) return;
    const upd = () => {
      const all = main.clientHeight - HEADER_PX;
      const top = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - HEADER_PX;
      const next = { w: el.clientWidth, h: Math.round(top < all * 0.4 ? all - Math.max(0, top) : all) };
      setSize((s) => (s.w === next.w && s.h === next.h ? s : next));
    };
    upd();
    const ro = new ResizeObserver(upd);
    ro.observe(main);
    // the page: a block over this one came or grew
    for (let p: HTMLElement | null = el; p && p !== main; p = p.parentElement) ro.observe(p);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** the controls panel (a bottom corner) would cover part of the sphere */
function panelHits(w: number, H: number, x: number, d: number, panelH: number): boolean {
  const left = w - SIDE_GAP - PANEL_PX;
  const top = H - 24 - panelH;
  const cx = Math.max(left, Math.min(x, w - SIDE_GAP));
  const cy = Math.max(top, Math.min(H / 2, H - 24));
  return Math.hypot(cx - x, cy - H / 2) < d / 2;
}

/** Where the wave starts from (owner 2026-12-07). */
function Waves() {
  const loading = useFlow((s) => s.loading);
  const ctx = usePlayer((s) => (s.context?.source === "wave" ? (s.context.id ?? "") : null));
  const { data: tracks } = useTracks();
  const { data: stats } = useTrackStats();
  const [pressed, setPressed] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ kind: string; ctx: string } | null>(null);
  const from = (kind: "random" | "forgotten") => {
    const t = pickStart(kind, tracks ?? [], stats ?? []);
    if (!t) return;
    setPicked({ kind, ctx: `track:${t.id}` });
    void useFlow.getState().start({ kind: "track", id: t.id, name: t.title }, [], { first: t });
  };
  const items: { key: string; label: string; title: string; on: boolean; run: () => void }[] = [
    { key: "plain", label: "Под меня", title: "Обычный «Поток»: знакомое и новое вперемешку", on: ctx === "", run: () => void useFlow.getState().start() },
    { key: "new", label: "Новинки", title: "Свежие релизы твоих исполнителей одной волной", on: ctx === "new", run: () => void useFlow.getState().start({ kind: "new", name: "новинки" }) },
    { key: "calm", label: "Спокойное", title: "Треки, которые звучат тише и мягче остальных в твоей библиотеке", on: ctx === "mood:calm", run: () => void useFlow.getState().start({ kind: "mood", mood: "calm", name: "спокойное" }) },
    { key: "energetic", label: "Энергичное", title: "Треки, которые звучат громче, плотнее и резче остальных в твоей библиотеке", on: ctx === "mood:energetic", run: () => void useFlow.getState().start({ kind: "mood", mood: "energetic", name: "энергичное" }) },
    { key: "random", label: "Случайный трек", title: "Любой трек из библиотеки, а дальше похожее на него. Ещё раз — другой трек", on: picked?.kind === "random" && picked.ctx === ctx, run: () => from("random") },
    { key: "forgotten", label: "Давно не слушал", title: "Начать с любимого, который дольше всего не звучал, а дальше похожее", on: picked?.kind === "forgotten" && picked.ctx === ctx, run: () => from("forgotten") },
  ];
  return (
    <div data-waves className="mb-4 flex flex-wrap gap-1.5">
      {items.map((i) => (
        <button
          key={i.key}
          disabled={loading || ((i.key === "random" || i.key === "forgotten") && !tracks?.length)}
          // the wave that plays: no restart by a stray click; the two picks give another track each time
          onClick={() => {
            if (i.on && i.key !== "random" && i.key !== "forgotten") return;
            setPressed(i.key);
            i.run();
          }}
          aria-pressed={i.on}
          title={i.title}
          className={`rounded-full px-3 py-1 text-xs transition-colors disabled:opacity-50 ${loading && pressed === i.key ? "animate-pulse !opacity-100" : ""} ${i.on ? "bg-accent text-accent-fg" : "bg-surface-3 text-fg hover:bg-fg/20"}`}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

function FlowControls({ panel, waves }: { panel?: boolean; waves: boolean }) {
  const { novelty, setNovelty } = useFlow();
  return (
    <div className={panel ? "p-4" : ""}>
      {waves && <Waves />}
      <div className="flex items-center gap-3 text-sm">
        <span className="text-muted">Знакомое</span>
        <Slider className="flex-1" min={0} max={1} step={0.05} value={novelty} onChange={setNovelty} />
        <span className="text-muted">Новое</span>
      </div>
      <FlowState pct={Math.round(novelty * 100)} />
    </div>
  );
}

/** the options of the picture in the form the scenes take them */
function stageLook(hero: Item | undefined): StageLook {
  const on = (k: string) => opt<boolean>("flow", hero, k);
  return {
    scene: VIEWS.find(([k]) => k === opt<string>("flow", hero, "view"))?.[0] ?? "sphere",
    covers: opt<Amount>("flow", hero, "covers"),
    fog: on("fog"),
    glass: on("glass"),
    dust: on("dots"),
    speed: { slow: 0.4, normal: 1, fast: 2.2 }[opt<string>("flow", hero, "spin")] ?? 1,
    react: opt<number>("flow", hero, "react") / 100,
    motion: opt<number>("flow", hero, "motion") / 100,
    bass: on("bass"),
    mid: on("mid"),
    high: on("high"),
    level: on("level"),
    events: on("events"),
  };
}

/** The picture with the controls: the top of this page, or a block of «Главная» (the same options for both). */
export function FlowHero({ title }: { title?: boolean }) {
  const playing = usePlayer((s) => s.playing);
  const root = useRef<HTMLDivElement>(null);
  const { w, h } = useRoom(root);
  const hero = useLayout((s) => s.zones.flow.find((i) => i.id === "hero"));
  const card = opt<string>("flow", hero, "view") === "card";
  const waves = opt<boolean>("flow", hero, "waves");
  const panel = opt<"right" | "left" | "center">("flow", hero, "panel");
  const bg = opt<number>("flow", hero, "panelBg");
  const height = opt<string>("flow", hero, "height");
  const look = useMemo(() => stageLook(hero), [hero]);
  useEffect(() => {
    if (!card) explainStill();
  }, [card]);
  if (card)
    return (
      // «Без шара» (owner 2026-12-06): the Home card, the slider and its details under it
      <div ref={root} className="pt-2">
        {title && <h1 className="font-display px-6 pb-5 text-3xl font-semibold @max-[700px]:px-4 @max-[700px]:text-2xl">Поток</h1>}
        <FlowCard />
        <div className="mx-6 mt-4 max-w-xl @max-[700px]:mx-4">
          <FlowControls waves={waves} />
        </div>
      </div>
    );
  // Owner 2026-12-06: the picture stays in the middle of the page area. The controls lie over it in a corner or under
  // the button; where they would cover the sphere / not fit, they go under the picture.
  const H = Math.max(420, height === "half" ? h * 0.55 : height === "peek" ? h - 110 : h);
  const panelH = PANEL_H + (waves ? WAVES_H : 0);
  const d = stageDiameter(w || 1, H);
  // what the panel in a corner must not cover: the ball itself (with covers it fills the circle), the dotted cover
  const solid = look.scene === "wave" ? 0 : look.scene === "cover" ? d * DOTCOVER.side * 1.2 : look.covers === "none" ? d * SPHERE.alone : d;
  // under the button: below the label and the line that says what «Поток» is doing. «Обложка»: the middle is the picture
  const under = look.scene === "cover" ? H - panelH - 56 : H * labelAt(look.scene) + (26 * d) / 680 + 42;
  const stacked = w > 0 && (panel === "center" ? under + panelH + 40 > H || w < PANEL_PX + 32 : w < PANEL_PX + SIDE_GAP * 2 || panelHits(w, H, w / 2, solid, panelH));
  const heroH = stacked ? Math.max(340, H - 170 - (waves ? WAVES_H / 2 : 0)) : H;
  const sphereD = stageDiameter(w || 1, heroH);
  const at: React.CSSProperties =
    panel === "center" ? { left: "50%", transform: "translateX(-50%)", top: under, maxHeight: heroH - under - 12 } : { [panel]: SIDE_GAP, bottom: 24, maxHeight: heroH - 36 };
  return (
    <div ref={root}>
      <div className="relative overflow-hidden" style={{ height: heroH }}>
        {look.scene !== "wave" && look.dust && (
          <FlowDots playing={playing} sphereX={w / 2} sphereD={look.scene === "cover" ? sphereD * DOTCOVER.side * 1.2 : sphereD} react={{ bass: look.bass ? look.react : 0, high: look.high ? look.react : 0 }} />
        )}
        <div className="absolute inset-0">
          <FlowStage look={look} />
        </div>
        {!stacked && (
          <div
            data-flow-panel={panel}
            className={`absolute overflow-y-auto rounded-lg ${bg > 0 ? "shadow-lg backdrop-blur" : ""}`}
            style={{ width: PANEL_PX, background: `color-mix(in srgb, var(--h-surface) ${bg}%, transparent)`, ...at }}
          >
            <FlowControls panel waves={waves} />
          </div>
        )}
      </div>
      {stacked && (
        <div className="mx-auto w-[420px] max-w-[calc(100%-2rem)]">
          <FlowControls waves={waves} />
        </div>
      )}
    </div>
  );
}

export function Flow() {
  const rows = useZoneRows("flow");
  return (
    <div className="space-y-8 pb-10">
      {/* no page title with the sphere: the sphere and its label say «Поток» */}
      <ZoneRows
        rows={rows}
        gap="gap-y-8"
        render={(i) =>
          i.id === "hero" ? (
            <FlowHero title />
          ) : i.id === "history" ? (
            <History limit={opt<number>("flow", i, "count")} />
          ) : i.id === "discoveries" ? (
            <Discoveries limit={opt<number>("flow", i, "count")} />
          ) : null
        }
      />
    </div>
  );
}
