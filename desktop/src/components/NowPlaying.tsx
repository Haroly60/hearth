// Fullscreen "now playing" (SPEC §7.2): A = spectrum visualizer, B = synced lyrics.
// Covers the sidebar + main area; the queue panel (left) and the player bar stay usable.
// Blur, glow and shadows live only here.
import { useMenu } from "./ContextMenu";
import { CreditTitle, useCredits } from "./CreditTitle";
import { useEffect, useRef, useState } from "react";

import { useOpt, useQueueRight } from "../lib/layout";
import { useNav, useUI, type VizCover } from "../lib/nav";
import { coverAccent as pickCover } from "../lib/scheme";
import { useBaseAccent } from "../lib/theme";
import { usePlayer } from "../player/store";
import { Cover } from "./Cover";
import { IChevron } from "./icons";
import { Slider } from "./Slider";
import { useQueuePanelWidth } from "./QueuePanel";
import { WindowControls } from "./WindowControls";
import { CoverBackground } from "./nowplaying/CoverBackground";
import { Disk } from "./nowplaying/Disk";
import { explainStill } from "../lib/motion";
import { Fog } from "./nowplaying/Fog";
import { Lyrics } from "./nowplaying/Lyrics";
import { vizColors } from "./nowplaying/colors";
import { Visualizer, type VizStyle } from "./nowplaying/Visualizer";
const NO_TRACK = { title: "", artists: [] as string[] };

export const fpsProbe = { value: 0 };
const setFps = (f: number) => (fpsProbe.value = f);

const STYLES: [VizStyle, string][] = [
  ["circle", "Круг"],
  ["dots", "Точки"],
  ["fog", "Туман"],
];

const COVERS: [VizCover, string][] = [
  ["disk", "Диск"],
  ["round", "Круг"],
  ["square", "Квадрат"],
];

function Choice<T extends string>({ label, name, items, value, onChange }: { label: string; name: string; items: [T, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-16 shrink-0">{label}</span>
      <div className="flex flex-1 rounded-full bg-white/10 p-0.5" role="radiogroup" aria-label={name}>
        {items.map(([k, l]) => (
          <button key={k} role="radio" aria-checked={value === k} onClick={() => onChange(k)} className={`flex-1 rounded-full px-2 py-1 transition-colors ${value === k ? "bg-white/90 text-black" : "text-white/75 hover:text-white"}`}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

const AUTOHIDE_MS = 3000;

/** Round on/off icon: filled = on, dim with a slash = off; disabled = the style does not use it. */
function IconToggle({ on, disabled, onClick, title, children }: { on: boolean; disabled?: boolean; onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`no-drag relative flex h-8 w-8 items-center justify-center rounded-full transition-colors disabled:opacity-35 ${
        on ? "bg-white/90 text-black" : "bg-black/30 text-white/60 hover:text-white"
      }`}
    >
      {children}
      {!on && <span className="pointer-events-none absolute h-[1.5px] w-5 rotate-45 rounded bg-current" />}
    </button>
  );
}

const IImage = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <path d="M4 17l5-5 4 4 2.5-2.5L20 17.5" />
    <circle cx="15.5" cy="9" r="1.5" />
  </svg>
);

/** Top bar + cursor fade after 3 s without the mouse; any move / key brings them back. Not while «Вид» is
 * open or the pointer is over the bar. The player bar below never hides (it is not part of this overlay). */
function useIdle(active: boolean) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!active) {
      setIdle(false);
      return;
    }
    let timer = window.setTimeout(() => setIdle(true), AUTOHIDE_MS);
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), AUTOHIDE_MS);
    };
    const evs = ["mousemove", "mousedown", "keydown", "wheel"] as const;
    for (const e of evs) window.addEventListener(e, wake, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const e of evs) window.removeEventListener(e, wake);
    };
  }, [active]);
  return idle;
}

export function NowPlaying() {
  const { nowPlaying: open, npMode, vizStyle, vizScale, vizCover, setNowPlaying, setNpMode, setVizStyle, setVizScale, setVizCover, coverBg, setCoverBg } = useUI();
  const queueRight = useQueueRight();
  // «Текст»: over the whole width (the owner's default) or gathered to the middle (Настройки → «Расположение» → «Плеер»)
  const centered = useOpt<string>("player", "lyrics", "place") === "center";
  const queueW = useQueuePanelWidth();
  const t = usePlayer((s) => s.queue[s.index] ?? null);
  const c = useCredits(t ?? NO_TRACK);
  const playing = usePlayer((s) => s.playing);
  const pulse = useRef<HTMLDivElement>(null);
  const accent = useBaseAccent(); // no cover → the theme accent, not grey
  const [viewOpen, setViewOpen] = useState(false);
  const [overBar, setOverBar] = useState(false);
  const viewBox = useRef<HTMLDivElement>(null);
  const idle = useIdle(open && npMode === "viz" && !viewOpen && !overBar);
  const hideBar = idle && npMode === "viz";
  useEffect(() => {
    if (!viewOpen) return;
    const close = (e: MouseEvent) => !viewBox.current?.contains(e.target as Node) && setViewOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [viewOpen]);
  useEffect(() => {
    if (open && npMode === "viz") explainStill();
  }, [open, npMode]);
  if (!open || !t) return null;
  const glow = pickCover(t.palette) ?? t.palette?.[0] ?? "#555555";
  const colors = vizColors(t.palette, accent);
  const tab = (active: boolean) =>
    `rounded-full px-3.5 py-1 text-sm transition-colors ${active ? "bg-white/90 text-black" : "text-white/75 hover:text-white"}`;
  const coverPx = Math.round(Math.min(360, window.innerHeight * 0.36));
  // the record: a bit bigger than the old round cover; in «Точки» it is the whole picture's centre
  const tall = vizStyle === "circle"; // the only style with a height
  // «Круг» / «Туман»: halfway between the old 0.74 and «Точки» 1.15 (owner, 2026-12-03)
  const diskPx = Math.round(coverPx * (vizStyle === "dots" ? 1.15 : (0.74 + 1.15) / 2));

  // a square: its corners reach further than a circle of the same width, so it is smaller and the rings start further out
  const square = vizCover === "square";
  const coverSide = square ? Math.round(diskPx * 0.86) : diskPx;
  const inner = square ? coverSide * 0.66 : diskPx / 2;

  return (
    <div
      className="@container absolute inset-0 z-30 overflow-hidden text-white"
      style={{ ["--h-fg" as string]: "#ffffff", cursor: hideBar ? "none" : undefined }}
    >
      {/* «Туман» covers it whole */}
      <CoverBackground cover={t.cover} on={coverBg && !(npMode === "viz" && vizStyle === "fog")} strong={npMode === "lyrics"} accent={colors[0]} themeAccent={accent} />

      <div
        data-np-bar
        className={`drag-region relative z-10 flex items-center gap-2 px-5 pt-4 transition-opacity duration-500 ${hideBar ? "pointer-events-none opacity-0" : ""}`}
        onMouseEnter={() => setOverBar(true)}
        onMouseLeave={() => setOverBar(false)}
      >
        <button className="no-drag rounded-full bg-black/30 p-2 hover:bg-black/50" onClick={() => setNowPlaying(false)} title="Свернуть (Esc)">
          <IChevron dir="down" size={20} />
        </button>
        <div className="no-drag ml-2 flex rounded-full bg-black/30 p-0.5">
          <button className={tab(npMode === "viz")} onClick={() => setNpMode("viz")}>
            Визуализатор
          </button>
          <button className={tab(npMode === "lyrics")} onClick={() => setNpMode("lyrics")}>
            Текст
          </button>
        </div>
        <div className="flex-1" />
        {/* the visualizer's look is one panel (2026-12-07: four groups of buttons on the bar before); the lyrics have
            only the background */}
        {npMode === "lyrics" && (
          <IconToggle on={coverBg} onClick={() => setCoverBg(!coverBg)} title={`Фон из обложки: ${coverBg ? "включён" : "выключен"}`}>
            <IImage />
          </IconToggle>
        )}
        {npMode === "viz" && (
          <div className="no-drag relative" ref={viewBox}>
            <button
              className={`rounded-full px-3.5 py-1.5 text-sm ${viewOpen ? "bg-white/90 text-black" : "bg-black/30 text-white/75 hover:text-white"}`}
              onClick={() => setViewOpen(!viewOpen)}
              aria-expanded={viewOpen}
            >
              Вид
            </button>
            {viewOpen && (
              // everything stays in place: what a style does not use is dimmed, never hidden
              <div data-viz-look className="absolute right-0 top-full mt-2 w-80 space-y-3 rounded-lg bg-black/80 p-4 text-sm text-white/80 shadow-xl backdrop-blur">
                <Choice label="Стиль" name="Стиль визуализатора" items={STYLES} value={vizStyle} onChange={setVizStyle} />
                <Choice label="Обложка" name="Обложка в центре" items={COVERS} value={vizCover} onChange={setVizCover} />
                <div className={`flex items-center gap-3 ${tall ? "" : "opacity-40"}`} title={tall ? undefined : "Высота есть только у «Круга»"}>
                  <span className="w-16 shrink-0">Высота</span>
                  <Slider light className="flex-1" min={0.2} max={1} step={0.05} value={vizScale} onChange={setVizScale} />
                </div>
                <label className={`flex items-center gap-3 ${vizStyle === "fog" ? "opacity-40" : "cursor-pointer"}`} title={vizStyle === "fog" ? "«Туман» сам рисует фон" : undefined}>
                  <span className="flex-1">Фон из обложки</span>
                  <input type="checkbox" checked={coverBg} disabled={vizStyle === "fog"} onChange={(e) => setCoverBg(e.target.checked)} className="accent-[var(--h-accent)]" />
                </label>
              </div>
            )}
          </div>
        )}
        {!queueRight && <WindowControls onDark />}
      </div>

      {npMode === "viz" ? (
        <div className="absolute inset-0">
          {vizStyle === "fog" ? (
            <Fog palette={t.palette} fallback={accent} onFps={setFps} pulse={pulse} />
          ) : (
            <Visualizer style={vizStyle} colors={colors} scale={vizScale} innerRadius={inner} onFps={setFps} pulse={pulse} />
          )}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Disk cover={t.cover} size={coverSide} playing={playing} accent={colors[0]} pulseRef={pulse} shape={vizCover} />
          </div>
          <div className="absolute inset-x-0 bottom-8 text-center">
            <div className="font-display truncate px-8 text-2xl font-semibold"><CreditTitle c={c} /></div>
            <div className="truncate px-8 text-white/75">
              <ArtistLinks artists={c.artists} />
            </div>
          </div>
        </div>
      ) : (
        <div data-lyrics-page className={`absolute inset-0 top-14 grid grid-cols-[var(--np-cols)] items-center gap-12 px-12 pb-6 @max-[800px]:grid-cols-1 @max-[800px]:gap-4 @max-[800px]:px-6 ${centered ? "mx-auto max-w-[1280px]" : ""}`}
          // the queue at the right takes its width from the text's end: the cover and the start of the lines stay where
          // they are, while at least 420 px are left for the text (144 = paddings and gap). Owner 2026-12-23
          style={{ ["--np-cols" as string]: queueRight && !centered ? `minmax(0, max(5 / 12 * (100cqw - 144px), min(5 / 12 * (100cqw + ${queueW}px - 144px), 100cqw - 144px - 420px))) minmax(0, 1fr)` : "minmax(0, 5fr) minmax(0, 7fr)" }}
        >
          <div className="relative flex flex-col items-center @max-[800px]:hidden">
            {/* soft radial wash of the dominant colour, so the cover has no visible edge against the blur */}
            <div
              className="pointer-events-none absolute left-1/2 top-1/2 aspect-square w-[150%] -translate-x-1/2 -translate-y-1/2"
              style={{ background: `radial-gradient(circle, ${glow}88 0%, ${glow}33 35%, transparent 68%)` }}
            />
            <div
              className="relative rounded-[12px]"
              style={{
                boxShadow: [`0 0 0 1px ${glow}55`, `0 0 24px ${glow}aa`, `0 0 60px ${glow}88`, `0 0 120px ${glow}66`].join(", "),
              }}
            >
              <Cover hash={t.cover} size={1000} px={coverPx} rounded="rounded-[12px]" />
            </div>
            <div className="relative mt-6 w-full text-center">
              <div className="font-display truncate text-2xl font-semibold"><CreditTitle c={c} /></div>
              <div className="mt-1 truncate text-white/75">
                <ArtistLinks artists={c.artists} />
              </div>
            </div>
          </div>
          <div className="h-full min-h-0">
            <Lyrics track={t} centered={centered} />
          </div>
        </div>
      )}
    </div>
  );
}

/** Each artist of a track is its own link (a feat used to lead only to the first one). */
function ArtistLinks({ artists }: { artists: string[] }) {
  const go = useNav((s) => s.go); // any page change folds «Сейчас играет» (lib/nav.ts)
  return (
    <>
      {artists.map((a, k) => (
        <span key={a}>
          {k > 0 && ", "}
          <button
            className="hover:text-white hover:underline"
            onClick={() => go({ page: "artist", name: a })}
            onContextMenu={(e) => useMenu.getState().showArtist(e, a)}
          >
            {a}
          </button>
        </span>
      ))}
    </>
  );
}
