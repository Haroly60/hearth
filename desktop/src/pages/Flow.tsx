// «Поток» (SPEC §10): endless personal wave + «Новые находки» (SPEC §9.3).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { Cover } from "../components/Cover";
import { DOTCOVER } from "../components/flow/dotcover";
import { FlowDots } from "../components/flow/FlowDots";
import { type Amount, FlowStage, labelAt, type SceneName, type StageLook } from "../components/flow/FlowStage";
import { stageDiameter } from "../components/flow/scene";
import { FlowDetails, Novelty, useFlowFill, noveltyText } from "../components/flow/FlowSettings";
import { SPHERE } from "../components/flow/sphere";
import { OptField, OptList } from "../components/LayoutEditor";
import { type Item, liveOpts, opt, useLayout, useZoneRows } from "../lib/layout";
import { explainStill } from "../lib/motion";
import { useTrackStats, useTracks } from "../lib/queries";
import { usePlayer } from "../player/store";
import { IUndo, IPause, IPlay, IWave } from "../components/icons";
import { ZoneRows } from "../components/ZoneRows";
import { api } from "../lib/api";
import { type FlowSeed, pickStart, slideBack, useFlow, useFlowSwitch, useNovelty } from "../lib/flow";
import { SeedOff } from "../components/flow/SeedOff";
import { showWave } from "../components/ContextMenu";
import { useFlowNote } from "../lib/flownote";
import { fmtTime } from "../lib/format";
import { useToast } from "../lib/toast";
import { SectionTitle } from "./common";

export function FlowCard({
  compact,
  slider,
  moods,
  bg = "plain",
  fallbackCover,
}: {
  compact?: boolean;
  /** «Знакомое ↔ Новое» on the card itself */
  slider?: boolean;
  /** the mood buttons inside the card, under its text */
  moods?: string[];
  /** behind it (owner 2026-12-21): the «Поток» dots, or the cover of what plays, blurred */
  bg?: "plain" | "dots" | "covers";
  /** «covers»: when nothing is in the player, the last played one */
  fallbackCover?: string | null;
}) {
  const playingNow = usePlayer((s) => s.playing);
  const nowCover = usePlayer((s) => s.queue[s.index]?.cover ?? null);
  const { loading, active, playing, toggle } = useFlowSwitch();
  const note = useFlowNote();
  const hint = loading ? "Собираю…" : playing ? "Остановить «Поток»" : active ? "Продолжить «Поток»" : "Слушать «Поток»";
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={playing}
      title={hint}
      onClick={toggle}
      onContextMenu={(e) => showWave(e, null, "Поток")}
      data-flow-card
      onKeyDown={(e) => {
        // Enter only: Space stays the global play/pause (both at once toggled twice)
        if (e.key === "Enter") {
          e.preventDefault();
          toggle();
        }
      }}
      className={`group/flow relative isolate flex cursor-pointer select-none flex-wrap items-center gap-x-5 gap-y-3 overflow-hidden border-l-2 border-accent bg-surface-2 px-5 py-5 transition-colors [&:not(:has([data-flow-ctl]:hover)):hover]:bg-surface-3 ${
        compact ? "" : "mx-6 @max-[700px]:mx-4"
      } ${loading ? "cursor-progress" : ""}`}
    >
      {/* the cover of what plays, stretched over the card and blurred (owner 2026-12-21: one cover, not the recent
          ones together; an accent cloud at the sides left a bald middle) */}
      {bg === "covers" && (nowCover ?? fallbackCover) && (
        <div aria-hidden className="pointer-events-none absolute -inset-10 -z-10 opacity-35 blur-2xl saturate-150">
          <Cover hash={nowCover ?? fallbackCover} size={96} rounded="" className="!aspect-auto h-full w-full" />
        </div>
      )}
      {bg === "dots" && (
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          <FlowDots playing={playingNow} sphereX={48} sphereD={150} react={{ bass: 0.6, high: 0.6 }} edge={18} alpha={0.4} />
        </div>
      )}
      <div className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-transform [[data-flow-card]:not(:has([data-flow-ctl]:hover)):hover_&]:scale-105">
        {playing ? (
          <IPause size={24} />
        ) : (
          <>
            <IWave size={28} className={`transition-opacity [[data-flow-card]:not(:has([data-flow-ctl]:hover)):hover_&]:opacity-0 ${loading ? "animate-pulse" : ""}`} />
            <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity [[data-flow-card]:not(:has([data-flow-ctl]:hover)):hover_&]:opacity-100">
              <IPlay size={24} />
            </span>
          </>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="font-display text-xl font-semibold">Поток</div>
        {/* the second line, the same with or without the mood buttons: a wave from a track / artist / album says
            so here, with ✕ back to the plain one (owner 2026-12-22: it stood twice, by the title and in the row) */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
          <span className="min-w-0">
            {note ??
              (playing
                ? "Играет. Нажми, чтобы остановить."
                : active
                  ? "На паузе. Нажми, чтобы продолжить."
                  : "Музыка без конца под тебя: знакомое и новое вперемешку, подстраивается под пропуски и лайки.")}
          </span>
          {!note && <SeedOff className="min-w-0" />}
        </div>
        {moods && (
          <div data-flow-ctl className="mt-3 w-fit cursor-default" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <Waves only={moods} />
          </div>
        )}
      </div>
      {slider && (
        // not a press of the card: the slider works before the start and while it plays
        <div
          data-home-novelty
          data-flow-ctl
          // its own area, as a button has (owner 2026-12-21): the card does not light up under it
          // on dots or a blurred cover the words got lost (owner 2026-12-21)
          className={`-my-2 flex w-80 cursor-default items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors @max-[900px]:w-full ${
            // a light veil under the words, darker on hover (owner 2026-12-21: the light plate was too much)
            bg === "plain" ? "hover:bg-fg/5" : "bg-bg/20 hover:bg-bg/40"
          }`}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Novelty />
        </div>
      )}
    </div>
  );
}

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
  ["wave", "Волна", "Море из точек до горизонта"],
  ["cover", "Обложка", "Обложка того, что играет, из точек"],
];

/** options of the block that are not the picture's look: «Вернуть как было» leaves them */
const NOT_LOOK = ["view", "controls", "waves", "slider", "look"];

/** the look of this page, right here (the same options as Настройки → «Расположение» → «Поток») */
function FlowLook() {
  const hero = useLayout((s) => s.zones.flow.find((i) => i.id === "hero"));
  const setOpt = useLayout((s) => s.setOpt);
  const patch = useLayout((s) => s.patch);
  if (!hero) return null;
  const view = opt<string>("flow", hero, "view");
  const tuned = Object.keys(hero.opts ?? {}).some((k) => !NOT_LOOK.includes(k));
  const hide = () => {
    setOpt("flow", "hero", "controls", false);
    // the button was down the page: back to the picture
    requestAnimationFrame(() => document.querySelector("[data-scene]")?.scrollIntoView({ block: "end" }));
    useToast.getState().show({ text: "Настройки скрыты, они есть в «Расположении»", action: { label: "Вернуть", run: () => setOpt("flow", "hero", "controls", true) } }, 10_000);
  };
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
        opts={liveOpts("flow", hero).filter((o) => !NOT_LOOK.includes(o.key))}
        field={(o) => <OptField key={o.key} o={o} value={opt("flow", hero, o.key)} onChange={(v) => setOpt("flow", "hero", o.key, v)} />}
      />
      <div className="flex justify-between gap-3">
        <button onClick={hide} className="text-faint hover:text-fg" title="Убрать со страницы готовые потоки, ползунок, «Вид» и «Подробности»">
          Скрыть настройки
        </button>
        {tuned && (
          <button
            onClick={() => patch("flow", "hero", { opts: Object.fromEntries(Object.entries(hero.opts ?? {}).filter(([k]) => NOT_LOOK.includes(k))) })}
            className="text-faint hover:text-fg"
          >
            Вернуть как было
          </button>
        )}
      </div>
    </div>
  );
}

/** The line under the slider: «Подробности» and the share of new tracks on one level, a «Повторить» there when
 * the refill failed. Nothing in it appears / disappears on the 15 s status poll — the panel is anchored at the
 * bottom, so a line that came and went (2026-12-04) made the whole block jump up and down. */
function FlowState({ buttons, share }: { buttons: boolean; share: boolean }) {
  const [open, setOpen] = useState<"look" | "more" | null>(null);
  const novelty = useNovelty();
  const moved = useFlow((s) => s.moved != null && s.moved === novelty);
  const own = useFlow((s) => s.novelty);
  const { err, fill } = useFlowFill();
  return (
    <div className="text-xs">
      <div className="flex h-6 items-center gap-3">
        {buttons &&
          (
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
        {share && (
          <span data-share className="flex shrink-0 items-center gap-1 whitespace-nowrap text-muted">
            {noveltyText(novelty)}
            {moved && (
              <button onClick={slideBack} title={`Hearth сдвинул ползунок сам: в библиотеке мало похожего. Вернуть на ${Math.round(own * 100)}%`} className="rounded-full p-1 text-accent hover:bg-surface-3">
                <IUndo size={14} />
              </button>
            )}
          </span>
        )}
      </div>
      {buttons && open === "look" && <FlowLook />}
      {buttons && open === "more" && (
        <div className="mt-2 rounded-md bg-surface-2 p-3">
          <FlowDetails />
        </div>
      )}
    </div>
  );
}

const HEADER_PX = 48; // the sticky top bar of <main>
const PANEL_PX = 320; // the side panel with the controls
const SIDE_GAP = 32;
// the panel folded, by its parts (Parts)
const PAD_H = 32;
const WAVES_H = 106; // three lines of buttons
const SLIDER_H = 32;
const LINE_H = 32; // «Вид», «Подробности»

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
export function Waves({ only }: { /** these keys, in this order (the card on «Главная») */ only?: string[] }) {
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
  const every: { key: string; label: string; title: string; on: boolean; run: () => void; seed?: FlowSeed | null }[] = [
    { key: "plain", label: "Под меня", title: "Обычный «Поток»: знакомое и новое вперемешку", on: ctx === "", seed: null, run: () => void useFlow.getState().start() },
    { key: "new", label: "Новинки", title: "Свежие релизы твоих исполнителей вперемешку", on: ctx === "new", seed: { kind: "new", name: "новинки" }, run: () => void useFlow.getState().start({ kind: "new", name: "новинки" }) },
    { key: "calm", label: "Спокойное", title: "Треки, которые звучат тише и мягче остальных в твоей библиотеке", on: ctx === "mood:calm", seed: { kind: "mood", mood: "calm", name: "спокойное" }, run: () => void useFlow.getState().start({ kind: "mood", mood: "calm", name: "спокойное" }) },
    { key: "energetic", label: "Энергичное", title: "Треки, которые звучат громче, плотнее и резче остальных в твоей библиотеке", on: ctx === "mood:energetic", seed: { kind: "mood", mood: "energetic", name: "энергичное" }, run: () => void useFlow.getState().start({ kind: "mood", mood: "energetic", name: "энергичное" }) },
    { key: "random", label: "Случайный трек", title: "Любой трек из библиотеки, а дальше похожее на него. Ещё раз — другой трек", on: picked?.kind === "random" && picked.ctx === ctx, run: () => from("random") },
    { key: "forgotten", label: "Давно не слушал", title: "Начать с любимого, который дольше всего не звучал, а дальше похожее", on: picked?.kind === "forgotten" && picked.ctx === ctx, run: () => from("forgotten") },
  ];
  const items = only ? only.flatMap((k) => every.filter((i) => i.key === k)) : every;
  return (
    <div data-waves className="flex flex-wrap gap-1.5">
      {/* a wave from a track / artist / album plays: it is the one «on», ✕ turns it off (owner 2026-12-22); the home
          card says it in its second line instead */}
      {!only && (!picked || picked.ctx !== ctx) ? <SeedOff tone="accent" className="py-1 text-xs" /> : null}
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
          onContextMenu={(e) => i.seed !== undefined && showWave(e, i.seed, i.label)}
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

/** what of the controls is on the page; null = nothing (Настройки → «Расположение» → «Поток» has them all anyway) */
interface Parts {
  waves: boolean;
  slider: boolean;
  look: boolean;
}
function partsOf(hero: Item | undefined): Parts | null {
  const on = (k: string) => opt<boolean>("flow", hero, k);
  const p = { waves: on("waves"), slider: on("slider"), look: on("look") };
  return on("controls") && (p.waves || p.slider || p.look) ? p : null;
}

function FlowControls({ panel, parts }: { panel?: boolean; parts: Parts }) {
  return (
    <div className={`space-y-3 ${panel ? "p-4" : ""}`}>
      {parts.waves && <Waves />}
      {parts.slider && (
        <div className="flex items-center gap-3 text-sm">
          <Novelty share={false} />
        </div>
      )}
      {(parts.slider || parts.look) && <FlowState buttons={parts.look} share={parts.slider} />}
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
  const parts = partsOf(hero);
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
        {parts && (
          <div className="mx-6 mt-4 max-w-xl @max-[700px]:mx-4">
            <FlowControls parts={parts} />
          </div>
        )}
      </div>
    );
  // Owner 2026-12-06: the picture stays in the middle of the page area. The controls lie over it in a corner or under
  // the button; where they would cover the sphere / not fit, they go under the picture.
  const H = Math.max(420, height === "half" ? h * 0.55 : height === "peek" ? h - 110 : h);
  const panelH = PAD_H + (parts?.waves ? WAVES_H : 0) + (parts?.slider ? SLIDER_H : 0) + (parts?.slider || parts?.look ? LINE_H : 0);
  const d = stageDiameter(w || 1, H);
  // what the panel in a corner must not cover: the ball itself (with covers it fills the circle), the dotted cover
  const solid = look.scene === "wave" ? 0 : look.scene === "cover" ? d * DOTCOVER.side * 1.2 : look.covers === "none" ? d * SPHERE.alone : d;
  // under the button: below the label and the line that says what «Поток» is doing. «Обложка»: the middle is the picture
  const under = look.scene === "cover" ? H - panelH - 56 : H * labelAt(look.scene) + (26 * d) / 680 + 42;
  const stacked = !!parts && w > 0 && (panel === "center" ? under + panelH + 40 > H || w < PANEL_PX + 32 : w < PANEL_PX + SIDE_GAP * 2 || panelHits(w, H, w / 2, solid, panelH));
  const heroH = stacked ? Math.max(340, H - 170 - (parts.waves ? WAVES_H / 2 : 0)) : H;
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
        {parts && !stacked && (
          <div
            data-flow-panel={panel}
            className={`absolute overflow-y-auto rounded-lg ${bg > 0 ? "shadow-lg backdrop-blur" : ""}`}
            style={{ width: PANEL_PX, background: `color-mix(in srgb, var(--h-surface) ${bg}%, transparent)`, ...at }}
          >
            <FlowControls panel parts={parts} />
          </div>
        )}
      </div>
      {parts && stacked && (
        <div className="mx-auto w-[420px] max-w-[calc(100%-2rem)]">
          <FlowControls parts={parts} />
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
