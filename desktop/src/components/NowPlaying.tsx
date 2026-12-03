// Fullscreen "now playing" (SPEC §7.2): A = spectrum visualizer, B = synced lyrics.
// Covers the sidebar + main area; the queue panel (left) and the player bar stay usable.
// Blur, glow and shadows live only here.
import { useEffect, useRef, useState } from "react";

import { useNav, useUI } from "../lib/nav";
import { coverAccent as pickCover } from "../lib/scheme";
import { useBaseAccent } from "../lib/theme";
import { usePlayer } from "../player/store";
import { Cover } from "./Cover";
import { IChevron } from "./icons";
import { Slider } from "./Slider";
import { WindowControls } from "./WindowControls";
import { CoverBackground } from "./nowplaying/CoverBackground";
import { Disk } from "./nowplaying/Disk";
import { Fog } from "./nowplaying/Fog";
import { Lyrics } from "./nowplaying/Lyrics";
import { vizColors } from "./nowplaying/colors";
import { Visualizer, type VizStyle } from "./nowplaying/Visualizer";

export const fpsProbe = { value: 0 };
const setFps = (f: number) => (fpsProbe.value = f);

const STYLES: [VizStyle, string][] = [
  ["bars", "Полосы"],
  ["circle", "Круг"],
  ["dots", "Точки"],
  ["fog", "Туман"],
];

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

const IDisc = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="2.5" />
  </svg>
);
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
  const { nowPlaying: open, npMode, vizStyle, vizScale, vizDisk, setNowPlaying, setNpMode, setVizStyle, setVizScale, setVizDisk, coverBg, setCoverBg } = useUI();
  const t = usePlayer((s) => s.queue[s.index] ?? null);
  const playing = usePlayer((s) => s.playing);
  const pulse = useRef<HTMLDivElement>(null);
  const accent = useBaseAccent(); // no cover → the theme accent, not grey
  const go = useNav((s) => s.go);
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
  if (!open || !t) return null;
  const glow = pickCover(t.palette) ?? t.palette?.[0] ?? "#555555";
  const colors = vizColors(t.palette, accent);
  const tab = (active: boolean) =>
    `rounded-full px-3.5 py-1 text-sm transition-colors ${active ? "bg-white/90 text-black" : "text-white/75 hover:text-white"}`;
  const coverPx = Math.round(Math.min(360, window.innerHeight * 0.36));
  // the record: a bit bigger than the old round cover; in «Точки» it is the whole picture's centre
  const round = vizStyle !== "bars";
  const tall = vizStyle === "bars" || vizStyle === "circle"; // styles with a height
  const diskPx = Math.round(vizStyle === "dots" ? coverPx * 1.15 : coverPx * 0.74);

  return (
    <div
      className="@container absolute inset-0 z-30 overflow-hidden text-white"
      style={{ ["--h-fg" as string]: "#ffffff", cursor: hideBar ? "none" : undefined }}
    >
      <CoverBackground cover={t.cover} on={coverBg} strong={npMode === "lyrics"} accent={colors[0]} themeAccent={accent} />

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
        {/* one segmented switch of styles; «Диск» and «Фон» are separate on/off icons; «Высота» lives in «Вид».
            Everything always stays in place: what a style does not use is dimmed, never hidden */}
        {npMode === "viz" && (
          <div className="no-drag flex rounded-full bg-black/30 p-0.5" role="radiogroup" aria-label="Стиль визуализатора">
            {STYLES.map(([k, label]) => (
              <button key={k} role="radio" aria-checked={vizStyle === k} className={tab(vizStyle === k)} onClick={() => setVizStyle(k)}>
                {label}
              </button>
            ))}
          </div>
        )}
        {npMode === "viz" && (
          <IconToggle
            on={vizDisk}
            disabled={!round}
            onClick={() => setVizDisk(!vizDisk)}
            title={round ? `Диск: ${vizDisk ? "включён — обложка вращающейся пластинкой" : "выключен — обычный круг"}` : "Диск: только для «Круг», «Точки», «Туман»"}
          >
            <IDisc />
          </IconToggle>
        )}
        <IconToggle
          on={coverBg}
          disabled={npMode === "viz" && vizStyle === "fog"}
          onClick={() => setCoverBg(!coverBg)}
          title={npMode === "viz" && vizStyle === "fog" ? "Фон из обложки: «Туман» сам рисует фон" : `Фон из обложки: ${coverBg ? "включён" : "выключен"}`}
        >
          <IImage />
        </IconToggle>
        {npMode === "viz" && (
          <div className="no-drag relative" ref={viewBox}>
            <button
              className={`rounded-full px-3.5 py-1.5 text-xs ${viewOpen ? "bg-white/90 text-black" : "bg-black/30 text-white/75 hover:text-white"}`}
              onClick={() => setViewOpen(!viewOpen)}
              aria-expanded={viewOpen}
            >
              Вид
            </button>
            {viewOpen && (
              <div className="absolute right-0 top-full mt-2 w-60 rounded-lg bg-black/80 p-3 text-xs text-white/80 shadow-xl backdrop-blur">
                <div className={`flex items-center gap-3 ${tall ? "" : "opacity-40"}`}>
                  <span>Высота</span>
                  <Slider light className="flex-1" min={0.2} max={1} step={0.05} value={vizScale} onChange={setVizScale} />
                </div>
                {!tall && <div className="mt-1.5 text-white/50">В этом стиле высоты нет</div>}
              </div>
            )}
          </div>
        )}
        <WindowControls onDark />
      </div>

      {npMode === "viz" ? (
        <div className="absolute inset-0">
          {vizStyle === "fog" ? (
            <Fog palette={t.palette} fallback={accent} onFps={setFps} pulse={pulse} />
          ) : (
            <Visualizer style={vizStyle} colors={colors} scale={vizScale} innerRadius={diskPx / 2} onFps={setFps} pulse={pulse} />
          )}
          {round ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <Disk cover={t.cover} size={diskPx} playing={playing} accent={colors[0]} pulseRef={pulse} plain={!vizDisk} />
            </div>
          ) : (
            <div className="absolute left-8 top-20 flex max-w-[70%] items-center gap-5">
              <Cover hash={t.cover} size={320} px={112} rounded="rounded-[8px]" />
              <div className="min-w-0">
                <div className="font-display truncate text-3xl font-semibold">{t.title}</div>
                <div className="mt-1 truncate text-lg text-white/75">{t.artists.join(", ")}</div>
              </div>
            </div>
          )}
          {round && (
            <div className="absolute inset-x-0 bottom-8 text-center">
              <div className="font-display truncate px-8 text-2xl font-semibold">{t.title}</div>
              <div className="truncate px-8 text-white/75">{t.artists.join(", ")}</div>
            </div>
          )}
        </div>
      ) : (
        <div className="absolute inset-0 top-14 grid grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-center gap-12 px-12 pb-6 @max-[800px]:grid-cols-1 @max-[800px]:gap-4 @max-[800px]:px-6">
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
              <div className="font-display truncate text-2xl font-semibold">{t.title}</div>
              <button
                className="mt-1 max-w-full truncate text-white/75 hover:underline"
                onClick={() => {
                  setNowPlaying(false);
                  go({ page: "artist", name: t.artists[0] });
                }}
              >
                {t.artists.join(", ")}
              </button>
            </div>
          </div>
          <div className="h-full min-h-0">
            <Lyrics track={t} />
          </div>
        </div>
      )}
    </div>
  );
}
