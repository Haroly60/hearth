// «Поток» tab: the picture and the start / stop button. One of the scenes — «Точки» (dots.ts), «Шар», «Течение», «Орбита» (sphere.ts,
// river.ts, orbit.ts) — drawn on a Canvas 2D; the smoke comes from a small WebGL buffer (volume.ts). This file owns
// what they share: the clock, the sound (audio.ts), the colours that glide between covers (tones.ts), the covers
// (tiles.ts), the rare events and the load. Frames: ≤30 FPS while the picture is in sight, 0 otherwise.
// «New» tiles of the sphere are accent squares with the app mark, pure decoration, never tied to tracks. Only track /
// album covers: playlist covers (and «Любимые треки») never get in.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { api, coverUrl } from "../../lib/api";
import { useFlow, useFlowSwitch } from "../../lib/flow";
import { stillMotion } from "../../lib/motion";
import { useTrackStats, useTracks } from "../../lib/queries";
import { toHex } from "../../lib/scheme";
import { usePlayer } from "../../player/store";
import { IPause, IPlay } from "../icons";
import { hexToRgb } from "../nowplaying/colors";
import { ease, makeBandReader, makeEnvelopes, makeSpring } from "./audio";
import { DOTBALL, makeDotBall } from "./dots";
import { innerCount, makeOrbit, middleSide } from "./orbit";
import { makeRiver, RIVER } from "./river";
import { type Env, type Scene, stageDiameter } from "./scene";
import { makeSphere } from "./sphere";
import { familiarCovers, makeTiles } from "./tiles";
import { makeGlide, mistTones, type RGB, toLab } from "./tones";
import { TOP_QUALITY } from "./volume";

export type SceneName = "dots" | "sphere" | "free" | "orbit";
export type Amount = "few" | "normal" | "many";

/** covers by the «Обложек» option; px of a thumbnail; where a click starts / stops «Поток», px from the middle */
const SCENES: Record<SceneName, { make(n: number): Scene; n: Record<Amount, number>; cell: number; inner?(n: number): number; hit(w: number, h: number): number }> = {
  dots: { make: makeDotBall, n: { few: 0, normal: 0, many: 0 }, cell: 16, hit: (w, h) => stageDiameter(w, h) * DOTBALL.radius },
  sphere: { make: makeSphere, n: { few: 40, normal: 68, many: 100 }, cell: 96, hit: (w, h) => stageDiameter(w, h) / 2 },
  free: { make: makeRiver, n: { few: 14, normal: 26, many: 44 }, cell: 160, hit: (_, h) => h * RIVER.clear },
  orbit: { make: makeOrbit, n: { few: 16, normal: 28, many: 44 }, cell: 160, inner: innerCount, hit: (w, h) => middleSide(w, h) * 0.6 },
};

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
/** s: how long the stage wakes up / calms down, the colours flow over, the middle cover changes */
const WAKE = 1.1;
const CALM = 1.9;
const COLOURS = 0.9;
const CHANGE = 1.7;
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
  const n = SCENES[sceneName].n[look.covers] ?? SCENES[sceneName].n.normal;
  const covers = useMemo(() => {
    // wait for all three: a partial list (library before stats) would fill the tiles and then reshuffle them
    if (!n || !tracks || !stats || !listsDone) return [];
    const skip = new Set((lists ?? []).map((p) => p.cover).filter((c): c is string => !!c));
    if (sceneName === "orbit" && cover) skip.add(cover); // it is in the middle
    return familiarCovers(tracks, stats, n, skip);
  }, [tracks, stats, lists, listsDone, n, sceneName, cover]);

  const [over, setOver] = useState(false);
  // «Точки», «Орбита»: the middle is the picture, the label comes only when it is needed
  const quiet = (sceneName === "orbit" || sceneName === "dots") && playing && !over;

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
    const scene = def.make(n);
    const tiles = makeTiles(n, def.cell, def.inner?.(n));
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
    // the middle cover («Орбита»)
    const now: Env["now"] = { img: null, was: null, k: 1, hash: null };
    let coming: HTMLImageElement | null = null;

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

    const loadMiddle = () => {
      if (sceneName !== "orbit") return;
      const h = live.current.cover;
      if (h === now.hash) return;
      const first = now.hash === null && now.img === null;
      now.hash = h;
      if (coming) coming.onload = coming.onerror = null;
      const put = (img: HTMLImageElement | null) => {
        coming = null;
        now.was = now.img;
        now.img = img;
        now.k = first && !img ? 1 : 0;
        dirty = true;
        wake.current();
      };
      if (!h) return put(null);
      const img = (coming = new Image());
      img.decoding = "async";
      img.onload = () => put(img);
      img.onerror = () => put(null);
      img.src = coverUrl(h, 640)!; // the size the record of «Сейчас играет» uses: already in the cache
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
      if (gap < 1000 / FPS - 2) return schedule();
      const t0 = performance.now();
      last = at;
      const calm = stillMotion.matches;
      const dt = calm ? 0 : Math.min(0.1, gap / 1000);
      const { look: L, sounds: on, covers: list, novelty: nov, trackId: id } = live.current;
      readColours();
      tiles.assign(list);
      loadMiddle();

      // the smoke gets coarser when frames come late for 2 s; a frozen window (other workspace) says nothing
      if (!calm && gap < 400) {
        late = Math.max(0, late + (gap > 1450 / FPS ? gap : -gap * 1.5));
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
      if (now.k < 1) {
        now.k = calm ? 1 : Math.min(1, now.k + dt / CHANGE);
        if (now.k === 1) now.was = null;
        dirty = true;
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
        now,
      };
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
      if (stillMotion.matches && !dirty)
        timer = window.setTimeout(() => {
          timer = 0;
          raf = requestAnimationFrame(frame);
        }, 500);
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
      if (coming) coming.onload = coming.onerror = null;
      scene.free();
      tiles.free();
      cv.width = cv.height = 0;
    };
  }, [sceneName, n]);

  const hit = (e: React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) <= SCENES[sceneName].hit(r.width, r.height);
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
      <div className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-500 ${quiet ? "opacity-0" : ""}`}>
        <div
          className="flex flex-col items-center justify-center rounded-full"
          style={{
            width: L * 2,
            height: L * 2,
            background: sceneName === "dots" ? undefined : "radial-gradient(circle closest-side, rgba(0,0,0,0.6) 0%, rgba(0,0,0,0.44) 50%, rgba(0,0,0,0) 100%)",
          }}
        >
          <span className={`font-display font-semibold leading-tight ${sceneName === "dots" ? "text-fg" : "text-white"}`} style={{ fontSize: 24 * k, textShadow: sceneName === "dots" ? undefined : "0 1px 10px rgba(0,0,0,0.55)" }}>
            Поток
          </span>
          <span className={`${sceneName === "dots" ? "text-fg" : "text-white/90"} ${loading ? "animate-pulse" : ""}`} style={{ marginTop: 4 * k }}>
            {playing ? <IPause size={Math.round(18 * k)} /> : <IPlay size={Math.round(18 * k)} />}
          </span>
        </div>
      </div>
    </div>
  );
}
