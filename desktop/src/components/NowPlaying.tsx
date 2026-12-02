// Fullscreen "now playing" (SPEC §7.2): A = spectrum visualizer, B = synced lyrics.
// Covers the sidebar + main area; the queue panel (left) and the player bar stay usable.
// Blur, glow and shadows live only here.
import { useRef } from "react";

import { coverUrl } from "../lib/api";
import { useNav, useUI } from "../lib/nav";
import { useBaseAccent } from "../lib/theme";
import { usePlayer } from "../player/store";
import { Cover } from "./Cover";
import { IChevron } from "./icons";
import { WindowControls } from "./WindowControls";
import { CoverBackground } from "./nowplaying/CoverBackground";
import { Disk } from "./nowplaying/Disk";
import { Lyrics } from "./nowplaying/Lyrics";
import { vizColors } from "./nowplaying/colors";
import { Visualizer, type VizStyle } from "./nowplaying/Visualizer";

export const fpsProbe = { value: 0 };
const setFps = (f: number) => (fpsProbe.value = f);

/** (before 2026-12-02) CSS-blurred cover; replaced by CoverBackground — to be removed after the owner's OK */
export function Background({ cover, strong }: { cover: string | null; strong?: boolean }) {
  // a 96px thumbnail upscaled is already soft; the blur layer is static and only the wrapper animates
  const bg = coverUrl(cover, 96);
  return (
    <div className="absolute inset-0 overflow-hidden bg-bg">
      {bg && (
        <div className="absolute -inset-[8%] will-change-transform" style={{ animation: "breathe 9s ease-in-out infinite alternate" }}>
          <div
            className="absolute inset-0 bg-cover bg-center"
            style={{ backgroundImage: `url(${bg})`, filter: `blur(${strong ? 70 : 40}px) saturate(1.15)` }}
          />
        </div>
      )}
      <div className="absolute inset-0" style={{ background: `rgba(0,0,0,${strong ? 0.5 : 0.35})` }} />
    </div>
  );
}

const STYLES: [VizStyle, string][] = [
  ["bars", "Полосы"],
  ["mirror", "Зеркало"],
  ["circle", "Круг"],
  ["dots", "Точки"],
];

export function NowPlaying() {
  const { nowPlaying: open, npMode, vizStyle, vizScale, setNowPlaying, setNpMode, setVizStyle, setVizScale, coverBg, setCoverBg } = useUI();
  const t = usePlayer((s) => s.queue[s.index] ?? null);
  const playing = usePlayer((s) => s.playing);
  const pulse = useRef<HTMLDivElement>(null);
  const accent = useBaseAccent(); // no cover → the theme accent, not grey
  const go = useNav((s) => s.go);
  if (!open || !t) return null;
  const glow = t.palette?.[0] ?? "#555555";
  const colors = vizColors(t.palette, accent);
  const tab = (active: boolean) =>
    `rounded-full px-3.5 py-1 text-sm transition-colors ${active ? "bg-white/90 text-black" : "text-white/75 hover:text-white"}`;
  const coverPx = Math.round(Math.min(360, window.innerHeight * 0.36));
  // the record: a bit bigger than the old round cover; in «Точки» it is the whole picture's centre
  const diskPx = Math.round(vizStyle === "dots" ? coverPx * 1.15 : coverPx * 0.74);

  return (
    <div className="@container absolute inset-0 z-30 overflow-hidden text-white" style={{ ["--h-fg" as string]: "#ffffff" }}>
      <CoverBackground cover={t.cover} on={coverBg} strong={npMode === "lyrics"} accent={colors[0]} themeAccent={accent} />

      <div className="drag-region relative z-10 flex items-center gap-2 px-5 pt-4">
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
        {npMode === "viz" && (
          <div className="no-drag flex rounded-full bg-black/30 p-0.5">
            {STYLES.map(([k, label]) => (
              <button key={k} className={tab(vizStyle === k)} onClick={() => setVizStyle(k)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <button
          className={`no-drag ml-1 whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs ${coverBg ? "bg-white/90 text-black" : "bg-black/30 text-white/75 hover:text-white"}`}
          onClick={() => setCoverBg(!coverBg)}
          title="Размытая обложка с медленным дрейфом под визуализатором и текстом"
        >
          <span className="@max-[1100px]:hidden">Фон из обложки</span>
          <span className="hidden @max-[1100px]:inline">Фон</span>
        </button>
        {npMode === "viz" && vizStyle !== "dots" && (
          <label className="no-drag ml-1 flex items-center gap-2 rounded-full bg-black/30 px-3 py-1.5 text-xs text-white/75" title="Высота визуализатора">
            <span className="@max-[1100px]:hidden">Высота</span>
            <input
              type="range"
              min={0.2}
              max={1}
              step={0.05}
              value={vizScale}
              onChange={(e) => setVizScale(+e.target.value)}
              className="w-20 accent-white @max-[1100px]:w-14"
            />
          </label>
        )}
        <WindowControls onDark />
      </div>

      {npMode === "viz" ? (
        <div className="absolute inset-0">
          <Visualizer style={vizStyle} colors={colors} scale={vizScale} innerRadius={diskPx / 2} onFps={setFps} pulse={pulse} />
          {vizStyle === "circle" || vizStyle === "dots" ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <Disk cover={t.cover} size={diskPx} playing={playing} accent={colors[0]} pulseRef={pulse} />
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
          {(vizStyle === "circle" || vizStyle === "dots") && (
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
