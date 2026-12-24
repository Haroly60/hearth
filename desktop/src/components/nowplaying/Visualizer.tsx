// Spectrum visualizer (SPEC §7.2 A): FFT 4096 -> 80 log-spaced bands 30 Hz..16 kHz,
// attack/release smoothing, colours from the cover palette. «Круг» = spectrum rays around the record
// (the bar styles «Полосы» / «Зеркало» were removed by the owner on 2026-12-03).
// "dots" (style B, 2026-12-02): a dark matrix of dots — no bars; a slow noise field, dots grow towards the
// edges, the middle is left for the record, the bass swells them. Drawn at 30 FPS.
// The same loop writes the bass pulse of the record (`pulse`: a transform, compositor-only).
import { onWindowShown, windowHidden } from "../../lib/shown";
import { type RefObject, useEffect, useRef } from "react";

import type { VizStyleName } from "../../lib/nav";
import { stillMotion } from "../../lib/motion";
import { engine } from "../../player/engine";
import { dotNoise } from "./dotfield";

export type VizStyle = VizStyleName;
const DOT_STEP = 18; // css px
const DOT_FPS = 30;
/** circle / fog: smooth at 60, and no more on a 120–144 Hz screen (2.4× the work for nothing seen, 2026-12-22) */
const MAX_FPS = 60;

const BANDS = 80;
const F_LO = 30;
const F_HI = 16000;

interface Props {
  style: VizStyle;
  colors: [string, string];
  /** for "circle": radius (css px) of the cover in the middle */
  innerRadius?: number;
  /** height multiplier 0.2..1 (user setting) */
  scale?: number;
  onFps?: (fps: number) => void;
  /** the record in the middle: scaled ≤3.5 % by the bass */
  pulse?: RefObject<HTMLDivElement | null>;
}

/** per-frame cost of the last second, ms (probe for the resource check) */
export const vizCost = { drawMs: 0 };

export function Visualizer({ style, colors, innerRadius = 160, scale = 0.5, onFps, pulse }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const opts = useRef({ style, colors, innerRadius, scale, pulse });
  opts.current = { style, colors, innerRadius, scale, pulse };

  useEffect(() => {
    const canvas = ref.current!;
    const ctx2d = canvas.getContext("2d")!;
    const an = engine.viz;
    const bins = new Float32Array(an.frequencyBinCount);
    const binHz = engine.ctx.sampleRate / an.fftSize;
    // band edges in bins (fractional), log-spaced
    const edges = Array.from({ length: BANDS + 1 }, (_, i) => (F_LO * Math.pow(F_HI / F_LO, i / BANDS)) / binHz);
    const level = new Float32Array(BANDS);
    let raf = 0;
    let last = performance.now();
    let frames = 0;
    let fpsAt = last;
    let lastDraw = 0;
    let bass = 0;
    let cost = 0;
    const still = stillMotion;

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const sample = (lo: number, hi: number) => {
      // narrow low bands fall between bins: interpolate; wide high bands: take the max
      if (hi - lo < 1) {
        const c = (lo + hi) / 2;
        const i = Math.floor(c);
        const f = c - i;
        return bins[i] * (1 - f) + bins[Math.min(i + 1, bins.length - 1)] * f;
      }
      let m = -Infinity;
      for (let i = Math.floor(lo); i <= Math.min(Math.ceil(hi), bins.length - 1); i++) m = Math.max(m, bins[i]);
      return m;
    };

    let timer = 0;
    // the next frame: a timer wakes it right before it when frames are skipped (dots at 30), else the next rAF
    const next = () => {
      const gap = 1000 / (opts.current.style === "dots" ? DOT_FPS : MAX_FPS);
      const wait = lastDraw + gap - performance.now() - 3;
      if (wait > 4)
        timer = window.setTimeout(() => {
          timer = 0;
          raf = requestAnimationFrame(frame);
        }, wait);
      else raf = requestAnimationFrame(frame);
    };
    const frame = (now: number) => {
      raf = 0;
      const gap = 1000 / (opts.current.style === "dots" ? DOT_FPS : MAX_FPS);
      if (now - lastDraw < gap - 2) return next();
      lastDraw = now;
      next(); // first: a failing frame does not stop the loop
      const t0 = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      frames++;
      if (now - fpsAt >= 1000) {
        onFps?.((frames * 1000) / (now - fpsAt));
        vizCost.drawMs = frames ? cost / frames : 0;
        frames = 0;
        cost = 0;
        fpsAt = now;
      }
      an.getFloatFrequencyData(bins);
      const range = an.maxDecibels - an.minDecibels;
      for (let b = 0; b < BANDS; b++) {
        const db = sample(edges[b], edges[b + 1]);
        // music is roughly pink: tilt up the highs so the right side isn't always empty
        let v = (db - an.minDecibels) / range + (b / BANDS) * 0.12;
        v = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
        v = v * v; // quieter floor: only real peaks reach the top
        level[b] = v > level[b] ? level[b] + (v - level[b]) * Math.min(1, dt * 28) : level[b] + (v - level[b]) * Math.min(1, dt * 7);
      }
      // bass (≈30–150 Hz): the record's pulse
      let lo = 0;
      for (let b = 0; b < 12; b++) lo += level[b];
      bass += (lo / 12 - bass) * Math.min(1, dt * 12);
      const p = opts.current.pulse?.current;
      if (p) p.style.transform = still.matches ? "" : `scale(${(1 + 0.035 * Math.min(1, bass * 1.4)).toFixed(4)})`;
      draw(now / 1000);
      cost += performance.now() - t0;
    };

    // dots: preallocated buffers, nothing is allocated per frame (no GC churn at 30 FPS)
    let cap = 0;
    let dx = new Float32Array(0);
    let dy = new Float32Array(0);
    let dr = new Float32Array(0);
    let dk = new Uint8Array(0);
    const drawDots = (t: number, W: number, H: number, dpr: number, color: string, innerR: number) => {
      const step = DOT_STEP * dpr;
      const need = (Math.ceil(W / step) + 1) * (Math.ceil(H / step) + 1);
      if (need > cap) {
        cap = need;
        dx = new Float32Array(cap);
        dy = new Float32Array(cap);
        dr = new Float32Array(cap);
        dk = new Uint8Array(cap);
      }
      const cx = W / 2;
      const cy = H / 2;
      const clear = innerR * dpr * 1.3; // the record's place
      const maxD = Math.hypot(cx, cy);
      const tt = still.matches ? 0 : t;
      const swell = 1 + 0.7 * Math.min(1, bass * 1.4);
      const N = 6;
      let n = 0;
      for (let y = (H % step) / 2; y < H; y += step) {
        for (let x = (W % step) / 2; x < W; x += step) {
          const d = Math.hypot(x - cx, y - cy);
          if (d < clear) continue;
          const e = Math.min(1, (d - clear) / (maxD - clear));
          const ux = x / dpr;
          const uy = y / dpr;
          const f = dotNoise(ux, uy, tt);
          let v = Math.pow(e, 1.25) * (0.3 + 0.7 * f);
          // keep the title (bottom centre) and the top bar readable
          const titleBand = Math.max(0, 1 - Math.abs(ux - cx / dpr) / 340) * Math.max(0, (uy - (H / dpr - 150)) / 90);
          const topBand = Math.max(0, 1 - uy / 90);
          v *= 1 - Math.min(1, titleBand) * 0.9 - topBand * 0.6;
          if (v < 0.02) continue;
          dx[n] = x;
          dy[n] = y;
          dr[n] = Math.min(step * 0.45, (0.7 + 4.2 * v * swell) * dpr);
          dk[n] = Math.min(N - 1, Math.floor(Math.min(0.999, 0.06 + 0.62 * v + 0.15 * bass) * N));
          n++;
        }
      }
      ctx2d.fillStyle = color;
      for (let k = 0; k < N; k++) {
        ctx2d.globalAlpha = (k + 0.6) / N * 0.85;
        ctx2d.beginPath();
        for (let i = 0; i < n; i++) {
          if (dk[i] !== k) continue;
          ctx2d.moveTo(dx[i] + dr[i], dy[i]);
          ctx2d.arc(dx[i], dy[i], dr[i], 0, Math.PI * 2);
        }
        ctx2d.fill();
      }
      ctx2d.globalAlpha = 1;
    };

    const draw = (t: number) => {
      const { style, colors, innerRadius, scale } = opts.current;
      const W = canvas.width;
      const H = canvas.height;
      const dpr = window.devicePixelRatio || 1;
      ctx2d.clearRect(0, 0, W, H);
      if (style === "dots") return drawDots(t, W, H, dpr, colors[0], innerRadius);
      {
        const cx = W / 2;
        const cy = H / 2;
        const r0 = (innerRadius + 14) * dpr;
        const maxLen = (Math.min(W, H) / 2 - r0 - 8 * dpr) * scale;
        ctx2d.lineCap = "round";
        ctx2d.lineWidth = Math.max(2, ((2 * Math.PI * r0) / (BANDS * 2)) * 0.55);
        for (let i = 0; i < BANDS * 2; i++) {
          // mirror the spectrum around the circle so it is symmetric left/right
          const b = i < BANDS ? i : BANDS * 2 - 1 - i;
          const a = (i / (BANDS * 2)) * Math.PI * 2 - Math.PI / 2;
          const len = 3 * dpr + level[b] * maxLen;
          ctx2d.strokeStyle = b < BANDS / 2 ? colors[0] : colors[1];
          ctx2d.beginPath();
          ctx2d.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
          ctx2d.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
          ctx2d.stroke();
        }
      }
    };

    raf = requestAnimationFrame(frame);
    const vis = () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      raf = timer = 0;
      if (!windowHidden()) raf = requestAnimationFrame(frame);
    };
    const offWindow = onWindowShown(vis);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      ro.disconnect();
      offWindow();
    };
  }, [onFps]);

  return <canvas ref={ref} className="absolute inset-0 h-full w-full" />;
}

// probe for scripts (resource check): window.__hearthVizCost.drawMs
(globalThis as { __hearthVizCost?: typeof vizCost }).__hearthVizCost = vizCost;
