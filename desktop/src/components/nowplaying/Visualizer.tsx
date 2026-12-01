// Spectrum visualizer (SPEC §7.2 A): FFT 4096 -> 80 log-spaced bands 30 Hz..16 kHz,
// attack/release smoothing, falling peaks, colours from the cover palette.
import { useEffect, useRef } from "react";

import { engine } from "../../player/engine";

export type VizStyle = "bars" | "mirror" | "circle";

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
}

export function Visualizer({ style, colors, innerRadius = 160, scale = 0.5, onFps }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const opts = useRef({ style, colors, innerRadius, scale });
  opts.current = { style, colors, innerRadius, scale };

  useEffect(() => {
    const canvas = ref.current!;
    const ctx2d = canvas.getContext("2d")!;
    const an = engine.viz;
    const bins = new Float32Array(an.frequencyBinCount);
    const binHz = engine.ctx.sampleRate / an.fftSize;
    // band edges in bins (fractional), log-spaced
    const edges = Array.from({ length: BANDS + 1 }, (_, i) => (F_LO * Math.pow(F_HI / F_LO, i / BANDS)) / binHz);
    const level = new Float32Array(BANDS);
    const peak = new Float32Array(BANDS);
    const peakHold = new Float32Array(BANDS);
    const peakVel = new Float32Array(BANDS);
    let raf = 0;
    let last = performance.now();
    let frames = 0;
    let fpsAt = last;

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

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      frames++;
      if (now - fpsAt >= 1000) {
        onFps?.((frames * 1000) / (now - fpsAt));
        frames = 0;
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
        if (level[b] >= peak[b]) {
          peak[b] = level[b];
          peakHold[b] = 0.35;
          peakVel[b] = 0;
        } else if ((peakHold[b] -= dt) <= 0) {
          peakVel[b] += dt * 1.6;
          peak[b] = Math.max(level[b], peak[b] - peakVel[b] * dt);
        }
      }
      draw();
    };

    const draw = () => {
      const { style, colors, innerRadius, scale } = opts.current;
      const W = canvas.width;
      const H = canvas.height;
      const dpr = window.devicePixelRatio || 1;
      ctx2d.clearRect(0, 0, W, H);
      if (style === "circle") {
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
        return;
      }
      const gap = 0.28;
      const bw = W / BANDS;
      const w = bw * (1 - gap);
      const mirror = style === "mirror";
      const base = mirror ? H / 2 : H - 10 * dpr; // bars stand right above the player bar
      const maxH = (mirror ? H * 0.42 : H * 0.8) * scale;
      const grad = ctx2d.createLinearGradient(0, base, 0, base - maxH);
      grad.addColorStop(0, colors[0]);
      grad.addColorStop(1, colors[1]);
      const gradDown = ctx2d.createLinearGradient(0, base, 0, base + maxH);
      gradDown.addColorStop(0, colors[0]);
      gradDown.addColorStop(1, colors[1]);
      const rad = Math.min(w / 2, 4 * dpr);
      for (let b = 0; b < BANDS; b++) {
        const x = b * bw + (bw - w) / 2;
        const h = Math.max(2 * dpr, level[b] * maxH);
        ctx2d.fillStyle = grad;
        ctx2d.beginPath();
        ctx2d.roundRect(x, base - h, w, h, mirror ? [rad, rad, 0, 0] : [rad, rad, 1, 1]);
        ctx2d.fill();
        if (mirror) {
          ctx2d.fillStyle = gradDown;
          ctx2d.globalAlpha = 0.55;
          ctx2d.beginPath();
          ctx2d.roundRect(x, base, w, h * 0.8, [0, 0, rad, rad]);
          ctx2d.fill();
          ctx2d.globalAlpha = 1;
        }
        // peak caps
        const py = base - Math.max(2 * dpr, peak[b] * maxH) - 4 * dpr;
        ctx2d.fillStyle = colors[1];
        ctx2d.fillRect(x, py, w, 2 * dpr);
      }
    };

    raf = requestAnimationFrame(frame);
    const vis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) raf = requestAnimationFrame(frame);
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener("visibilitychange", vis);
    };
  }, [onFps]);

  return <canvas ref={ref} className="absolute inset-0 h-full w-full" />;
}
