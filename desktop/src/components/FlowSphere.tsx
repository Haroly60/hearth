// «Поток» tab: a slowly turning cloud of small covers on a sphere — the picture and the start/stop button.
// Canvas 2D with a hand-made projection (no WebGL / three.js): tiles always face the viewer, depth is
// perspective + fading of the back tiles. One atlas canvas holds every thumbnail; it is dropped when the
// tab is left. Frames: ≤30 FPS while the tab is open and the window visible, 0 otherwise.
// Familiar tiles = covers of recently played tracks (→ liked → random library); «new» tiles are accent
// squares with the app mark in a dark shade of the accent — pure decoration, never tied to tracks.
// Only track / album covers: playlist covers (and «Любимые треки») never get in. The «Знакомое ↔ Новое» slider only
// recolours tiles (smooth cross-fade); the sphere itself never rebuilds.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { api, coverUrl, type Track } from "../lib/api";
import { useFlow, useFlowSwitch } from "../lib/flow";
import { useTrackStats, useTracks } from "../lib/queries";
import { engine } from "../player/engine";
import { IPause, IPlay } from "./icons";
import { LOGO_PARTS } from "./Logo";

/** Tuning (owner's prototype v2) — change here, not in the logic. */
export const SPHERE = {
  tiles: 100,
  /** tile edge at a 350 px sphere; scales with the sphere (0.16 of the radius: the front ones no longer overlap) */
  tileAt350: 28,
  minTile: 20,
  /** per-tile size spread, ± share (stable per tile) */
  sizeSpread: 0.2,
  tiltDeg: 12.6,
  /** rad/s */
  spinStopped: 0.12,
  spinPlaying: 0.3,
  /** whole-sphere scale on the bass, ≤ 4 % */
  pulse: 0.04,
  /** alpha of the farthest tile (nearest = 1) */
  alphaBack: 0.18,
  /** camera distance in sphere radii (perspective strength) */
  camera: 3.2,
  fps: 30,
  /** a tile changes its cover only while it is at the back (dimmed): depth z below this (−1 back … 1 front) */
  swapBelowZ: -0.35,
  /** seconds for a tile to cross-fade between cover and mark */
  fade: 0.6,
  /** the «Поток» label at a sphere of `labelAt` px: backing radius, font and icon px — all scale with the sphere */
  labelAt: 680,
  labelRadius: 84,
  labelFont: 24,
  labelIcon: 18,
  /** thumbnail size requested from Core and stored in the atlas, px */
  thumb: 96,
  /** sphere diameter bounds, px (2026-12-03: the sphere fills the visible height of the tab) */
  minDiameter: 340,
  maxDiameter: 1000,
  /** share of the box's smaller side */
  fill: 0.9,
};

export const sphereDiameter = (w: number, h: number) =>
  Math.max(SPHERE.minDiameter, Math.min(SPHERE.maxDiameter, Math.min(w, h) * SPHERE.fill));

/** probe for scripts: covers swapped after the first fill, and the frontmost depth any swap happened at */
export const sphereProbe = { swaps: 0, maxZ: -1 };
(globalThis as { __hearthSphere?: typeof sphereProbe }).__hearthSphere = sphereProbe;

const CELL = SPHERE.thumb;
const COLS = 11; // 11 × 10 cells: 100 covers + the mark + a blank
const MARK = SPHERE.tiles;
const BLANK = SPHERE.tiles + 1;

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fibonacci lattice (even spread), a per-tile size and a fixed order in which tiles turn «new». */
function makeLattice(n: number) {
  const rnd = mulberry32(20261203);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const pts = Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    return { x: Math.cos(golden * i) * r, y, z: Math.sin(golden * i) * r, size: 1 + (rnd() * 2 - 1) * SPHERE.sizeSpread };
  });
  const rank = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [rank[i], rank[j]] = [rank[j], rank[i]];
  }
  return { pts, rank }; // tile i turns «new» once rank[i] < round(novelty × n)
}

/** Covers for the familiar tiles, best first: recently played → liked → the rest of the library
 * (stable shuffle). Unique covers first; with fewer than n, they repeat as a cycle (never twice in a row). */
export function familiarCovers(tracks: Track[], recent: { id: string }[], n: number, exclude: Set<string> = new Set()): string[] {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const own = tracks.filter((t) => !t.preview && t.cover);
  const order = [
    ...recent.map((r) => byId.get(r.id)).filter((t): t is Track => !!t && !t.preview),
    ...own.filter((t) => t.liked > 0).sort((a, b) => b.added_at - a.added_at),
    ...own.map((t) => ({ t, k: hash(t.id) })).sort((a, b) => a.k - b.k).map((x) => x.t),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of order) {
    if (!t.cover || seen.has(t.cover) || exclude.has(t.cover)) continue;
    seen.add(t.cover);
    out.push(t.cover);
    if (out.length >= n) return out;
  }
  if (!out.length) return out;
  const base = out.length;
  for (let i = 0; out.length < n; i++) out.push(out[i % base]);
  return out;
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function cellXY(c: number) {
  return [(c % COLS) * CELL, Math.floor(c / COLS) * CELL] as const;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, s: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, s, s, r);
}

let logoPaths: { p: Path2D; kind: string; fill: string; opacity: number }[] | null = null;

/** The mark cell: an accent square with the app mark in a dark shade of the accent on top. */
function drawMark(g: CanvasRenderingContext2D, accent: string) {
  logoPaths ??= LOGO_PARTS.map((x) => ({ p: new Path2D(x.d), kind: x.kind, fill: x.fill, opacity: x.opacity }));
  const [x, y] = cellXY(MARK);
  g.clearRect(x, y, CELL, CELL);
  g.save();
  roundRect(g, x + 1, y + 1, CELL - 2, CELL * 0.1);
  g.clip();
  g.fillStyle = accent;
  g.fillRect(x, y, CELL, CELL);
  const h = CELL * 0.62;
  const k = h / 950;
  g.translate(x + (CELL - 580 * k) / 2, y + (CELL - h) / 2);
  g.scale(k, k);
  // black over the accent at low alpha = a darker shade of the same hue (the parts keep their relative depth)
  g.fillStyle = "#000000";
  for (const p of logoPaths) {
    g.globalAlpha = 0.42 * (p.kind === "stone" ? (p.fill === "#767676" ? 0.75 : 1) : Math.min(1, p.opacity + 0.3));
    g.fill(p.p, "evenodd");
  }
  g.restore();
}

function drawBlank(g: CanvasRenderingContext2D, surface: string) {
  const [x, y] = cellXY(BLANK);
  g.clearRect(x, y, CELL, CELL);
  roundRect(g, x + 1, y + 1, CELL - 2, CELL * 0.1);
  g.fillStyle = surface;
  g.fill();
}

export function FlowSphere({ className = "" }: { className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const novelty = useFlow((s) => s.novelty);
  const { loading, playing, active, toggle } = useFlowSwitch();
  const { data: tracks } = useTracks();
  const { data: stats } = useTrackStats();
  const { data: lists, isFetched: listsDone } = useQuery({ queryKey: ["playlists"], queryFn: api.playlists, staleTime: 60_000 });
  const [boxD, setBoxD] = useState(SPHERE.labelAt);
  const covers = useMemo(() => {
    // wait for all three: a partial list (library before stats) would fill the tiles and then reshuffle them
    if (!tracks || !stats || !listsDone) return [];
    const notTracks = new Set((lists ?? []).map((p) => p.cover).filter((c): c is string => !!c));
    return familiarCovers(tracks, stats, SPHERE.tiles, notTracks);
  }, [tracks, stats, lists, listsDone]);

  // live values for the frame loop (no re-subscribing per render)
  const live = useRef({ novelty, playing, covers });
  live.current = { novelty, playing, covers };

  useEffect(() => {
    const cv = canvas.current!;
    const wrap = box.current!;
    const g = cv.getContext("2d")!;
    const atlas = document.createElement("canvas");
    atlas.width = COLS * CELL;
    atlas.height = Math.ceil((SPHERE.tiles + 2) / COLS) * CELL;
    const ag = atlas.getContext("2d")!;
    const { pts, rank } = makeLattice(SPHERE.tiles);
    const n = SPHERE.tiles;
    // familiar tiles get covers by rank: the tiles that stay familiar longest show the most recent covers
    const byRank = Array.from({ length: n }, (_, i) => i).sort((a, b) => rank[b] - rank[a]);
    const coverOfTile = new Array<string | null>(n).fill(null);
    const loaded = new Array<boolean>(n).fill(false);
    // a new cover for a tile that already shows one waits here (loaded) until the tile turns to the back
    const wanted = new Array<string | null | undefined>(n).fill(undefined);
    const ready = new Array<HTMLImageElement | null>(n).fill(null);
    const mix = new Float32Array(n); // 0 = cover, 1 = mark
    const sx = new Float32Array(n);
    const sy = new Float32Array(n);
    const sz = new Float32Array(n);
    const ss = new Float32Array(n);
    const order = Array.from({ length: n }, (_, i) => i);
    const imgs = new Set<HTMLImageElement>();
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const bins = new Float32Array(engine.viz.frequencyBinCount);
    const binHz = engine.ctx.sampleRate / engine.viz.fftSize;
    const bLo = Math.max(1, Math.floor(30 / binHz));
    const bHi = Math.ceil(150 / binHz);

    let colors = { accent: "", surface: "" };
    const readColors = () => {
      const cs = getComputedStyle(document.documentElement);
      const next = { accent: cs.getPropertyValue("--h-accent").trim() || "#c9c3b6", surface: cs.getPropertyValue("--h-surface-2").trim() || "#212126" };
      if (next.accent !== colors.accent || next.surface !== colors.surface) {
        colors = next;
        drawMark(ag, colors.accent);
        drawBlank(ag, colors.surface);
        dirty = true;
      }
    };

    let coversKey = "";
    const paint = (tile: number, img: HTMLImageElement) => {
      const [x, y] = cellXY(tile);
      ag.save();
      ag.clearRect(x, y, CELL, CELL);
      roundRect(ag, x + 1, y + 1, CELL - 2, CELL * 0.1);
      ag.clip();
      ag.drawImage(img, x, y, CELL, CELL);
      ag.restore();
      loaded[tile] = true;
      img.src = ""; // let the decoded image go now
      dirty = true;
    };
    const load = (h: string, done: (img: HTMLImageElement) => void) => {
      const img = new Image();
      imgs.add(img);
      img.decoding = "async";
      img.onload = () => {
        imgs.delete(img);
        done(img);
      };
      img.onerror = () => imgs.delete(img);
      img.src = coverUrl(h, SPHERE.thumb)!;
    };
    const assignCovers = (list: string[]) => {
      const key = list.join(",");
      if (key === coversKey) return;
      coversKey = key;
      // stable: a tile keeps its cover while that cover is still in the list; only the covers that dropped out
      // are replaced (by the new ones, in rank order) — one new play changes a tile or two, not all of them
      const left = new Map<string, number>();
      for (const h of list) left.set(h, (left.get(h) ?? 0) + 1);
      const keep = new Array<string | null>(n).fill(null);
      for (const tile of byRank) {
        const cur = wanted[tile] === undefined ? coverOfTile[tile] : wanted[tile];
        if (cur && (left.get(cur) ?? 0) > 0) {
          keep[tile] = cur;
          left.set(cur, left.get(cur)! - 1);
        }
      }
      const fresh = list.filter((h) => {
        const k = left.get(h) ?? 0;
        if (k <= 0) return false;
        left.set(h, k - 1);
        return true;
      });
      let next = 0;
      byRank.forEach((tile) => {
        const h = keep[tile] ?? fresh[next++] ?? null;
        if ((wanted[tile] === undefined ? coverOfTile[tile] : wanted[tile]) === h) return;
        if (!loaded[tile] || !h) {
          // nothing shown yet (or no cover any more): take it right away
          wanted[tile] = undefined;
          ready[tile] = null;
          coverOfTile[tile] = h;
          loaded[tile] = false;
          if (h)
            load(h, (img) => {
              if (coverOfTile[tile] === h && wanted[tile] === undefined) paint(tile, img);
            });
          return;
        }
        // a cover is on screen: never swap it in sight — load now, swap when the tile is at the back
        wanted[tile] = h;
        ready[tile] = null;
        load(h, (img) => {
          if (wanted[tile] === h) ready[tile] = img;
        });
      });
    };
    /** swap the waiting covers of tiles that are at the back now (reduced motion: nothing turns — swap at once) */
    const swapHidden = (calm: boolean) => {
      for (let i = 0; i < n; i++) {
        const img = ready[i];
        if (!img || (!calm && sz[i] > SPHERE.swapBelowZ)) continue;
        sphereProbe.swaps++;
        sphereProbe.maxZ = Math.max(sphereProbe.maxZ, sz[i]);
        coverOfTile[i] = wanted[i] ?? null;
        wanted[i] = undefined;
        ready[i] = null;
        paint(i, img);
      }
    };

    let W = 0;
    let H = 0;
    let dpr = 1;
    const resize = () => {
      dpr = window.devicePixelRatio || 1;
      const r = wrap.getBoundingClientRect();
      W = r.width;
      H = r.height;
      cv.width = Math.max(1, Math.round(W * dpr));
      cv.height = Math.max(1, Math.round(H * dpr));
      setBoxD(sphereDiameter(W, H));
      dirty = true;
    };
    const geom = () => {
      const d = sphereDiameter(W, H);
      const tile = Math.max(SPHERE.minTile, (SPHERE.tileAt350 * d) / 350);
      // the lattice radius leaves room for the tiles and the pulse inside the diameter
      return { R: d / 2 - tile * 0.6, tile };
    };
    // first frame: tiles that start «new» are already marks (no fade-in on open)
    {
      const k = Math.round(live.current.novelty * n);
      for (let i = 0; i < n; i++) mix[i] = rank[i] < k ? 1 : 0;
    }

    let angle = 0;
    let spin = live.current.playing ? SPHERE.spinPlaying : SPHERE.spinStopped;
    let bass = 0;
    let raf = 0;
    let timer = 0;
    let last = performance.now();
    let lastDraw = 0;
    let lastColors = 0;
    let dirty = true;
    const tilt = (SPHERE.tiltDeg * Math.PI) / 180;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);

    const draw = (scale: number) => {
      const { R, tile } = geom();
      const cx = W / 2;
      const cy = H / 2;
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      const cam = SPHERE.camera;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const x1 = p.x * ca + p.z * sa;
        const z1 = -p.x * sa + p.z * ca;
        const y2 = p.y * ct - z1 * st;
        const z2 = p.y * st + z1 * ct; // + towards the viewer
        const k = (cam / (cam - z2)) * scale;
        sx[i] = cx + x1 * R * k;
        sy[i] = cy - y2 * R * k;
        sz[i] = z2;
        ss[i] = tile * p.size * k;
      }
      // back to front; the order barely changes between frames, so insertion sort is ~linear
      for (let i = 1; i < n; i++) {
        const v = order[i];
        let j = i - 1;
        while (j >= 0 && sz[order[j]] > sz[v]) {
          order[j + 1] = order[j];
          j--;
        }
        order[j + 1] = v;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const back = SPHERE.alphaBack;
      for (const i of order) {
        const a = back + (1 - back) * ((sz[i] + 1) / 2);
        const s = ss[i];
        const x = sx[i] - s / 2;
        const y = sy[i] - s / 2;
        const m = coverOfTile[i] ? mix[i] : 1;
        if (m < 1) {
          const [ux, uy] = cellXY(loaded[i] ? i : BLANK);
          g.globalAlpha = a * (1 - m);
          g.drawImage(atlas, ux, uy, CELL, CELL, x, y, s, s);
        }
        if (m > 0) {
          const [ux, uy] = cellXY(MARK);
          g.globalAlpha = a * m;
          g.drawImage(atlas, ux, uy, CELL, CELL, x, y, s, s);
        }
      }
      g.globalAlpha = 1;
    };

    const frame = (now: number) => {
      raf = 0;
      const dt = Math.min(0.1, (now - last) / 1000);
      if (now - lastDraw < 1000 / SPHERE.fps - 2) {
        schedule();
        return;
      }
      last = now;
      lastDraw = now;
      if (now - lastColors > 500) {
        lastColors = now;
        readColors();
        assignCovers(live.current.covers);
      }
      const { novelty: nov, playing: on } = live.current;
      const calm = still.matches;
      // recolour towards the slider
      const k = Math.round(nov * n);
      let moving = false;
      for (let i = 0; i < n; i++) {
        const target = rank[i] < k ? 1 : 0;
        if (mix[i] !== target) {
          const step = calm ? 1 : dt / SPHERE.fade;
          mix[i] = target > mix[i] ? Math.min(target, mix[i] + step) : Math.max(target, mix[i] - step);
          moving = true;
        }
      }
      let scale = 1;
      if (!calm) {
        spin += ((on ? SPHERE.spinPlaying : SPHERE.spinStopped) - spin) * Math.min(1, dt * 2);
        angle = (angle + spin * dt) % (Math.PI * 2);
        if (on) {
          engine.viz.getFloatFrequencyData(bins);
          const range = engine.viz.maxDecibels - engine.viz.minDecibels;
          let lo = 0;
          for (let b = bLo; b <= bHi; b++) {
            const v = Math.max(0, Math.min(1, (bins[b] - engine.viz.minDecibels) / range || 0));
            lo += v * v;
          }
          lo /= bHi - bLo + 1;
          bass += (lo - bass) * Math.min(1, dt * 12);
        } else bass += (0 - bass) * Math.min(1, dt * 6);
        scale = 1 + SPHERE.pulse * Math.min(1, bass * 1.4);
      }
      if (!calm || moving || dirty) draw(scale);
      swapHidden(calm); // after draw: sz holds this frame's depths
      dirty = false;
      schedule();
    };

    const schedule = () => {
      if (document.hidden || raf || timer) return;
      // reduced motion: nothing turns — check for changes twice a second instead of every frame
      if (still.matches)
        timer = window.setTimeout(() => {
          timer = 0;
          raf = requestAnimationFrame(frame);
        }, 500);
      else raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      raf = 0;
      timer = 0;
    };
    const onVis = () => {
      if (document.hidden) stop();
      else {
        last = performance.now();
        dirty = true;
        schedule();
      }
    };

    resize();
    readColors();
    assignCovers(live.current.covers);
    const ro = new ResizeObserver(() => {
      resize();
      if (still.matches) {
        stop();
        schedule();
      }
    });
    ro.observe(wrap);
    document.addEventListener("visibilitychange", onVis);
    schedule();
    return () => {
      stop();
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      ready.fill(null);
      for (const im of imgs) {
        im.onload = null;
        im.src = "";
      }
      imgs.clear();
      atlas.width = atlas.height = 0; // free the atlas right away
      cv.width = cv.height = 0;
    };
  }, []);

  const hit = (e: React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    const d = sphereDiameter(r.width, r.height);
    return Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) <= d / 2;
  };
  const hint = loading ? "Собираю…" : playing ? "Остановить «Поток»" : active ? "Продолжить «Поток»" : "Слушать «Поток»";
  const k = boxD / SPHERE.labelAt; // the label grows with the sphere
  const L = SPHERE.labelRadius * k;
  return (
    <div
      ref={box}
      role="button"
      tabIndex={0}
      aria-label={hint}
      aria-pressed={playing}
      onClick={(e) => hit(e) && toggle()}
      onMouseMove={(e) => (e.currentTarget.style.cursor = hit(e) ? (loading ? "progress" : "pointer") : "")}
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
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div
          className="flex flex-col items-center justify-center rounded-full"
          style={{
            width: L * 2,
            height: L * 2,
            background: "radial-gradient(circle closest-side, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.66) 55%, rgba(0,0,0,0) 100%)",
          }}
        >
          <span className="font-display font-semibold leading-tight text-white" style={{ fontSize: SPHERE.labelFont * k }}>
            Поток
          </span>
          <span className={`text-accent ${loading ? "animate-pulse" : ""}`} style={{ marginTop: 4 * k }}>
            {playing ? <IPause size={Math.round(SPHERE.labelIcon * k)} /> : <IPlay size={Math.round(SPHERE.labelIcon * k)} />}
          </span>
        </div>
      </div>
    </div>
  );
}
