// «Поток» tab: the picture and the start / stop button. One of the scenes — «Шар» (sphere.ts), «Волна» (wave.ts),
// «Обложка» (dotcover.ts) — drawn on a Canvas 2D; the smoke and the dots come from WebGL. This file owns
// what they share: the clock, the sound (audio.ts), the colours that glide between covers (tones.ts), the covers
// (tiles.ts), the rare events and the load. Frames: ≤30 FPS while the picture is in sight, 0 otherwise.
// «New» tiles of the sphere are accent squares with the app mark, pure decoration, never tied to tracks. Only track /
// album covers: playlist covers (and «Любимые треки») never get in.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { api } from "../../lib/api";
import { useFlow, useFlowSwitch } from "../../lib/flow";
import { SeedOff } from "./SeedOff";
import { useFlowNote } from "../../lib/flownote";
import { stillMotion } from "../../lib/motion";
import { useTrackStats, useTracks } from "../../lib/queries";
import { toHex } from "../../lib/scheme";
import { usePlayer } from "../../player/store";
import { IPause, IPlay } from "../icons";
import { hexToRgb } from "../nowplaying/colors";
import { ease, makeBandReader, makeEnvelopes, makeSpring } from "./audio";
import { DOTCOVER, makeDotCover } from "./dotcover";
import { type Env, type Scene, stageDiameter } from "./scene";
import { makeSphere } from "./sphere";
import { familiarCovers, makeTiles } from "./tiles";
import { makeGlide, mistTones, type RGB, toLab } from "./tones";
import { TOP_QUALITY } from "./volume";
import { makeWave, WAVE } from "./wave";

export type SceneName = "sphere" | "wave" | "cover";
export type Amount = "none" | "few" | "normal" | "many";

interface Def {
  /** `wake`: something came in by itself (a picture), draw again even with the animations off */
  make(n: number, wake: () => void): Scene;
  /** covers by the «Обложки» option; px of a thumbnail */
  n: Record<Amount, number>;
  cell: number;
  /** where the label is (share of the height) and how far from it a click starts / stops «Поток», px */
  label: number;
  hit(w: number, h: number): number;
}
const NONE = { none: 0, few: 0, normal: 0, many: 0 };
const SCENES: Record<SceneName, Def> = {
  sphere: { make: makeSphere, n: { none: 0, few: 40, normal: 68, many: 100 }, cell: 96, label: 0.5, hit: (w, h) => stageDiameter(w, h) / 2 },
  wave: { make: makeWave, n: NONE, cell: 16, label: WAVE.label, hit: (_, h) => h * WAVE.label },
  cover: { make: (_, wake) => makeDotCover(wake), n: NONE, cell: 16, label: 0.5, hit: (w, h) => (stageDiameter(w, h) * DOTCOVER.side) / 2 },
};

/** the label's middle (share of the height) */
export const labelAt = (s: SceneName) => SCENES[s].label;

export interface StageLook {
  scene: SceneName;
  covers: Amount;
  fog: boolean;
  glass: boolean;
  dust: boolean;
  /** shares, 1 = as designed */
  speed: number;
  react: number;
  motion: number;
  bass: boolean;
  mid: boolean;
  high: boolean;
  level: boolean;
  events: boolean;
}

const FPS = 30;
/** nothing plays and the scene has calmed down: the drift is slow, every second frame is enough (2026-12-24: 26 % CPU on pause) */
const REST_FPS = 15;
/** s: how long the stage wakes up / calms down, the colours flow over */
const WAKE = 1.1;
const CALM = 1.9;
const COLOURS = 0.9;
/** s: the smoke gathers and spreads again after a change of track; not more often than `gap` */
const GATHER = { in: 0.7, out: 2.2, gap: 12 };
/** a glow on a strong hit: how long it fades, how long there is none after it (a random time between) */
const FLARE = { out: 1.5, gapMin: 9, gapMax: 22 };

/** probe for scripts (flowscenecheck): drawn frames, ms of our own work per frame, quality of the smoke */
const probe = { frames: 0, ms: 0, quality: TOP_QUALITY, bass: 0, mid: 0, high: 0, level: 0, energy: 0 };
(globalThis as { __hearthStage?: typeof probe }).__hearthStage = probe;

/** barely there noise (≤ 2 of 255): soft glows on a dark page would show 8-bit rings */
function makeGrain(g: CanvasRenderingContext2D) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const cg = c.getContext("2d")!;
  const im = cg.createImageData(128, 128);
  for (let i = 0; i < im.data.length; i += 4) {
    im.data[i] = im.data[i + 1] = im.data[i + 2] = 255;
    im.data[i + 3] = Math.floor(Math.random() * 3);
  }
  cg.putImageData(im, 0, 0);
  return g.createPattern(c, "repeat")!;
}

export function FlowStage({ look, className = "" }: { look: StageLook; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const novelty = useFlow((s) => s.novelty);
  const { loading, playing, active, toggle } = useFlowSwitch();
  // the picture lives with whatever sounds; the label and the button are about «Поток»
  const sounds = usePlayer((s) => s.playing);
  const trackId = usePlayer((s) => s.queue[s.index]?.id ?? null);
  const cover = usePlayer((s) => s.queue[s.index]?.cover ?? null);
  const palette = usePlayer((s) => s.queue[s.index]?.palette ?? null);
  const { data: tracks } = useTracks();
  const { data: stats } = useTrackStats();
  const { data: lists, isFetched: listsDone } = useQuery({ queryKey: ["playlists"], queryFn: api.playlists, staleTime: 60_000 });
  const [boxSize, setBoxSize] = useState({ w: 1, h: 1 });
  const { scene: sceneName } = look;
  const n = SCENES[sceneName].n[look.covers] ?? 0;
  const covers = useMemo(() => {
    // wait for all three: a partial list (library before stats) would fill the tiles and then reshuffle them
    if (!n || !tracks || !stats || !listsDone) return [];
    const skip = new Set((lists ?? []).map((p) => p.cover).filter((c): c is string => !!c));
    return familiarCovers(tracks, stats, n, skip);
  }, [tracks, stats, lists, listsDone, n]);

  const [over, setOver] = useState(false);
  // «Обложка»: the middle is the picture, the label comes only when it is needed
  const note = useFlowNote();
  const quiet = sceneName === "cover" && playing && !over && !note;
  const bare = sceneName !== "sphere"; // the label on the page itself, not on smoke

  // live values for the frame loop (no re-subscribing per render)
  const live = useRef({ novelty, sounds, covers, look, palette, cover, trackId, quiet });
  live.current = { novelty, sounds, covers, look, palette, cover, trackId, quiet };
  const wake = useRef(() => {});
  // animations off: the loop sleeps, so a change has to call it
  useEffect(() => wake.current(), [novelty, sounds, covers, look, palette, cover, quiet]);

  useEffect(() => {
    const cv = canvas.current!;
    const wrap = box.current!;
    const g = cv.getContext("2d")!;
    const def = SCENES[sceneName];
    const scene = def.make(n, () => {
      dirty = true;
      wake.current();
    });
    const tiles = makeTiles(n, def.cell);
    const read = makeBandReader();
    const env = makeEnvelopes();
    const spring = makeSpring();
    const glide = makeGlide(4); // three tones of the smoke + the accent
    const root = document.documentElement.style;

    const grain = makeGrain(g);

    let W = 0;
    let H = 0;
    let dpr = 1;
    let raf = 0;
    let timer = 0;
    let inSight = true;
    let last = performance.now();
    let dirty = true;
    let energy = live.current.sounds ? 1 : 0;
    let quality = TOP_QUALITY;
    let late = 0;
    let fps = FPS;
    let target: RGB[] = [];
    let targetKey = "";
    let accentHex = "";
    let surface = "";
    let dark = true;
    let markDone = false;
    // events
    let gather = 0;
    let gatherFor = 0;
    let lastGather = -1e9;
    let flare = 0;
    let nextFlare = performance.now() + FLARE.gapMin * 1000;
    let track = live.current.trackId;

    const readColours = () => {
      const p = live.current.palette;
      const acc = root.getPropertyValue("--h-accent").trim() || "#c9c3b6";
      const surf = root.getPropertyValue("--h-surface-2").trim() || "#212126";
      const key = `${p?.join() ?? ""}|${acc}|${surf}`;
      if (key === targetKey) return;
      targetKey = key;
      accentHex = toHex(acc) ?? "#c9c3b6";
      surface = surf;
      dark = !root.getPropertyValue("color-scheme").includes("light");
      target = [...mistTones(p, accentHex), toLab(hexToRgb(accentHex))];
      markDone = false;
      dirty = true;
    };

    const resize = () => {
      dpr = window.devicePixelRatio || 1;
      W = wrap.clientWidth;
      H = wrap.clientHeight;
      cv.width = Math.max(1, Math.round(W * dpr));
      cv.height = Math.max(1, Math.round(H * dpr));
      setBoxSize({ w: W, h: H });
      dirty = true;
    };

    const frame = (at: number) => {
      raf = 0;
      const gap = at - last;
      if (gap < 1000 / fps - 2) return schedule();
      const t0 = performance.now();
      last = at;
      const calm = stillMotion.matches;
      const dt = calm ? 0 : Math.min(0.1, gap / 1000);
      const { look: L, sounds: on, covers: list, novelty: nov, trackId: id } = live.current;
      readColours();
      tiles.assign(list);

      // the smoke gets coarser when frames come late for 2 s; a frozen window (other workspace) says nothing
      if (!calm && gap < 400) {
        late = Math.max(0, late + (gap > 1450 / fps ? gap : -gap * 1.5));
        if (late > 2000 && quality > 0) {
          quality--;
          late = 0;
        }
      }

      energy += ((on ? 1 : 0) - energy) * (calm ? 1 : ease(dt, on ? WAKE : CALM));
      const h = env.step(dt, on && !calm ? read() : null);
      const r = calm ? 0 : L.react;
      const cap = (v: number) => Math.min(1.25, v * r);
      const bass = L.bass ? cap(h.bass) : 0;

      if (id !== track) {
        track = id;
        if (L.events && !calm && on && at - lastGather > GATHER.gap * 1000) {
          lastGather = at;
          gatherFor = GATHER.in * 2.2;
        }
      }
      gatherFor = Math.max(0, gatherFor - dt);
      gather += ((gatherFor > 0 ? 1 : 0) - gather) * ease(dt, gatherFor > 0 ? GATHER.in : GATHER.out / 2);
      if (L.events && L.bass && r > 0 && h.hit && on && at > nextFlare) {
        flare = 1;
        nextFlare = at + 1000 * (FLARE.gapMin + Math.random() * (FLARE.gapMax - FLARE.gapMin));
      }
      flareShown += (flare - flareShown) * ease(dt, 0.09);
      flare *= Math.exp(-dt / (FLARE.out / 2));

      const flowing = glide.step(target, calm ? 1 : ease(dt, COLOURS));
      if (flowing || !markDone) {
        tiles.colours(glide.now[3], surface);
        markDone = true;
      }
      label += ((live.current.quiet ? 0 : 1) - label) * (calm ? 1 : ease(dt, 0.22));

      const e: Env = {
        g, W, H, dpr, dt, calm, energy,
        bass,
        mid: L.mid ? cap(h.mid) : 0,
        high: L.high ? cap(h.high) : 0,
        level: L.level ? cap(h.level) : 0,
        swell: calm ? 0 : spring.step(dt, bass),
        gather,
        flare: flareShown * Math.min(1, r),
        speed: L.speed,
        motion: L.motion,
        fog: L.fog,
        glass: L.glass,
        dust: L.dust,
        tones: glide.now,
        target,
        label,
        accent: glide.now[3],
        dark,
        quality,
        tiles,
        novelty: nov,
        cover: live.current.cover,
      };
      fps = !on && energy < 0.02 && gather < 0.02 && flareShown < 0.02 && !flowing ? REST_FPS : FPS;
      if (L !== lastLook || nov !== lastNov) {
        lastLook = L;
        lastNov = nov;
        dirty = true;
      }
      if (tiles.take()) dirty = true;
      if (!calm || dirty || flowing) {
        dirty = false;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.globalAlpha = 1;
        g.clearRect(0, 0, W, H);
        scene.draw(e);
        if (dark) {
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.globalAlpha = 1;
          g.fillStyle = grain;
          g.fillRect(0, 0, cv.width, cv.height);
        }
      }
      // after drawing: the scene knows this frame's depths
      if (tiles.step(dt, calm, nov, scene.canSwap)) dirty = true;
      probe.frames++;
      probe.ms += (performance.now() - t0 - probe.ms) * 0.1;
      Object.assign(probe, { quality, energy, bass: e.bass, mid: e.mid, high: e.high, level: e.level });
      schedule();
    };
    let flareShown = 0;
    let label = live.current.quiet ? 0 : 1;
    let lastLook: StageLook | null = null;
    let lastNov = -1;

    const schedule = () => {
      if (document.hidden || !inSight || raf || timer) return;
      // animations off: nothing moves — look for changes twice a second instead of every frame
      // otherwise a timer wakes it right before its next frame: a rAF on every screen frame that skipped every
      // other one (every 4 of 5 at 144 Hz) still made Chromium produce each of them (2026-12-22)
      const wait = stillMotion.matches && !dirty ? 500 : last + 1000 / (live.current.sounds ? FPS : fps) - performance.now() - 3;
      if (wait > 4)
        timer = window.setTimeout(() => {
          timer = 0;
          raf = requestAnimationFrame(frame);
        }, wait);
      else raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      raf = timer = 0;
    };
    const start = () => {
      stop();
      dirty = true;
      schedule();
    };
    wake.current = () => {
      if (stillMotion.matches) start();
    };
    const onVis = () => (document.hidden ? stop() : start());

    resize();
    const ro = new ResizeObserver(() => {
      resize();
      start();
    });
    ro.observe(wrap);
    // scrolled down to the lists: no reason to draw
    const io = new IntersectionObserver(([x]) => {
      inSight = x.isIntersecting;
      if (inSight) start();
      else stop();
    });
    io.observe(wrap);
    document.addEventListener("visibilitychange", onVis);
    schedule();
    return () => {
      stop();
      wake.current = () => {};
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      scene.free();
      tiles.free();
      cv.width = cv.height = 0;
    };
  }, [sceneName, n]);

  const hit = (e: React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height * SCENES[sceneName].label) <= SCENES[sceneName].hit(r.width, r.height);
  };
  const hint = loading ? "Собираю…" : playing ? "Остановить «Поток»" : active ? "Продолжить «Поток»" : "Слушать «Поток»";
  const k = stageDiameter(boxSize.w, boxSize.h) / 680; // the label grows with the scene
  const L = 88 * k;
  return (
    <div
      ref={box}
      role="button"
      tabIndex={0}
      aria-label={hint}
      aria-pressed={playing}
      data-scene={sceneName}
      onClick={(e) => hit(e) && toggle()}
      onMouseMove={(e) => {
        const h = hit(e);
        e.currentTarget.style.cursor = h ? (loading ? "progress" : "pointer") : "";
        if (h !== over) setOver(h);
      }}
      onMouseLeave={() => setOver(false)}
      onKeyDown={(e) => {
        // Enter only: Space stays the global play/pause (both at once toggled twice)
        if (e.key === "Enter") {
          e.preventDefault();
          toggle();
        }
      }}
      className={`relative mx-auto h-full w-full select-none outline-none ${className}`}
    >
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
      <div className={`pointer-events-none absolute inset-x-0 flex h-0 items-center justify-center transition-opacity duration-500 ${quiet ? "opacity-0" : ""}`} style={{ top: `${SCENES[sceneName].label * 100}%` }}>
        <div
          className="flex shrink-0 flex-col items-center justify-center rounded-full"
          style={{
            width: L * 2,
            height: L * 2,
            background: bare ? undefined : "radial-gradient(circle closest-side, rgba(0,0,0,0.6) 0%, rgba(0,0,0,0.44) 50%, rgba(0,0,0,0) 100%)",
          }}
        >
          <span className={`font-display font-semibold leading-tight ${bare ? "text-fg" : "text-white"}`} style={{ fontSize: 24 * k, textShadow: bare ? undefined : "0 1px 10px rgba(0,0,0,0.55)" }}>
            Поток
          </span>
          <span className={`${bare ? "text-fg" : "text-white/90"} ${loading ? "animate-pulse" : ""}`} style={{ marginTop: 4 * k }}>
            {playing ? <IPause size={Math.round(18 * k)} /> : <IPlay size={Math.round(18 * k)} />}
          </span>
          {/* no height of its own: the label must not jump */}
          <span role="status" className="relative h-0 self-stretch">
            {!note && (
              <span className="pointer-events-auto absolute left-1/2 top-2 -translate-x-1/2" onClick={(e) => e.stopPropagation()}>
                <SeedOff tone={bare ? "plain" : "dark"} />
              </span>
            )}
            {note && (
              <span
                className={`absolute left-1/2 top-2 w-max max-w-64 -translate-x-1/2 rounded-full text-balance px-3 py-1 text-center text-sm ${bare ? "bg-surface-2 text-fg" : "bg-black/55 text-white"}`}
              >
                {note}
              </span>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
