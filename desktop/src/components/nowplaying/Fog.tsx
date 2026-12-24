// «Туман» (owner-approved 2026-12-03): a smoky field of the cover colours drifting slowly, swelling on the
// bass, fine dust floating up, a vignette (CSS, free); the record in the middle is optional («Диск»).
// Cheap by design: the smoke is a few soft blobs drawn into a tiny 160×90 buffer and scaled up with
// smoothing (no blur filter per frame); ~70 dust particles on the full-size canvas; 30 FPS.
// The same loop writes the bass pulse of the record (`pulse`: a transform, compositor-only).
import { onWindowShown, windowHidden } from "../../lib/shown";
import { type RefObject, useEffect, useRef } from "react";

import { stillMotion } from "../../lib/motion";
import { engine } from "../../player/engine";
import { hexToRgb, vivid } from "./colors";

export const FOG = {
  fps: 30,
  bufW: 160,
  bufH: 90,
  blobs: 6,
  particles: 70,
  /** blob drift speed, rad/s of their slow orbits */
  drift: 0.05,
  /** bass: extra blob radius share and brightness */
  swell: 0.18,
};

interface Props {
  /** cover palette (hex), best first; fallback when empty */
  palette: string[] | null | undefined;
  fallback: string;
  onFps?: (fps: number) => void;
  pulse?: RefObject<HTMLDivElement | null>;
}

const toRgb = (c: string): [number, number, number] => {
  if (c.startsWith("#")) return hexToRgb(c);
  // vivid() gives hsl(h s% l%)
  const m = c.match(/hsl\((\d+(?:\.\d+)?) (\d+(?:\.\d+)?)% (\d+(?:\.\d+)?)%\)/);
  if (!m) return [128, 128, 128];
  const h = +m[1] / 360;
  const s = +m[2] / 100;
  const l = +m[3] / 100;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    t = (t + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
};

/** smoke colours: palette lifted a bit (dark covers still give a visible haze), at least 3 */
export function fogColors(palette: string[] | null | undefined, fallback: string): [number, number, number][] {
  const p = (palette ?? []).filter(Boolean).slice(0, 4);
  const base = p.length ? p : [fallback];
  // smoke, not paint: lift dark colours a little, then mute (towards grey) and cap the brightness
  const out = base.map((c) => {
    const [r, g, b] = toRgb(vivid(c, 0.34, 0.25));
    const grey = (r + g + b) / 3;
    const k = Math.min(1, 150 / Math.max(r, g, b, 1));
    return [r, g, b].map((v) => Math.round((grey + (v - grey) * 0.62) * k)) as [number, number, number];
  });
  while (out.length < 3) out.push(out[out.length % base.length]);
  return out;
}

export function Fog({ palette, fallback, onFps, pulse }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const opts = useRef({ palette, fallback, pulse });
  opts.current = { palette, fallback, pulse };

  useEffect(() => {
    const cv = ref.current!;
    const g = cv.getContext("2d")!;
    const buf = document.createElement("canvas");
    buf.width = FOG.bufW;
    buf.height = FOG.bufH;
    const bg = buf.getContext("2d")!;
    const still = stillMotion;
    const an = engine.viz;
    const bins = new Float32Array(an.frequencyBinCount);
    const binHz = engine.ctx.sampleRate / an.fftSize;
    const bLo = Math.max(1, Math.floor(30 / binHz));
    const bHi = Math.ceil(150 / binHz);
    // blobs: slow Lissajous orbits, fixed per mount
    const blobs = Array.from({ length: FOG.blobs }, (_, i) => ({
      ax: 0.32 + 0.12 * Math.sin(i * 2.1),
      ay: 0.3 + 0.12 * Math.cos(i * 1.7),
      fx: 0.6 + 0.35 * ((i * 37) % 7) / 7,
      fy: 0.5 + 0.4 * ((i * 53) % 5) / 5,
      ph: i * 1.3,
      r: 0.22 + 0.16 * ((i * 29) % 4) / 4,
      c: i,
    }));
    // dust: positions in 0..1, rising
    const N = FOG.particles;
    const px = new Float32Array(N);
    const py = new Float32Array(N);
    const pv = new Float32Array(N);
    const ps = new Float32Array(N);
      for (let i = 0; i < N; i++) {
      px[i] = Math.random();
      py[i] = Math.random();
      pv[i] = 0.012 + Math.random() * 0.025; // screen heights per second
      ps[i] = 0.6 + Math.random() * 1.4;
    }
    const noise = document.createElement("canvas");
    noise.width = noise.height = 128;
    {
      const ng = noise.getContext("2d")!;
      const im = ng.createImageData(128, 128);
      for (let i = 0; i < im.data.length; i += 4) {
        const v = Math.random() < 0.5 ? 0 : 255;
        im.data[i] = im.data[i + 1] = im.data[i + 2] = v;
        im.data[i + 3] = 7 + Math.floor(Math.random() * 6);
      }
      ng.putImageData(im, 0, 0);
    }
    const grain = g.createPattern(noise, "repeat")!;
    let colorsKey = "";
    let cols: [number, number, number][] = [];
    let raf = 0;
    let last = performance.now();
    let lastDraw = 0;
    let bass = 0;
    let frames = 0;
    let fpsAt = last;
    let t = 0;

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const r = cv.getBoundingClientRect();
      cv.width = Math.max(1, Math.round(r.width * dpr));
      cv.height = Math.max(1, Math.round(r.height * dpr));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);

    const smoke = (b: number) => {
      const W = FOG.bufW;
      const H = FOG.bufH;
      bg.globalCompositeOperation = "source-over";
      bg.fillStyle = "#07070a";
      bg.fillRect(0, 0, W, H);
      bg.globalCompositeOperation = "screen"; // overlapping blobs blend, they do not burn out to white
      for (const o of blobs) {
        const x = W * (0.5 + o.ax * Math.sin(t * FOG.drift * o.fx * 6 + o.ph));
        const y = H * (0.5 + o.ay * Math.cos(t * FOG.drift * o.fy * 6 + o.ph * 0.7));
        const r = W * o.r * (1 + FOG.swell * b);
        const [cr, cg, cb] = cols[o.c % cols.length];
        const a = 0.42 + 0.2 * b;
        const grd = bg.createRadialGradient(x, y, 0, x, y, r);
        grd.addColorStop(0, `rgba(${cr},${cg},${cb},${a.toFixed(3)})`);
        grd.addColorStop(0.45, `rgba(${cr},${cg},${cb},${(a * 0.45).toFixed(3)})`);
        grd.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
        bg.fillStyle = grd;
        bg.fillRect(0, 0, W, H);
      }
      bg.globalCompositeOperation = "source-over";
    };

    // a timer wakes it right before its frame, not every screen frame (2026-12-22)
    let timer = 0;
    const next = () => {
      const wait = lastDraw + 1000 / FOG.fps - performance.now() - 3;
      if (wait > 4)
        timer = window.setTimeout(() => {
          timer = 0;
          raf = requestAnimationFrame(frame);
        }, wait);
      else raf = requestAnimationFrame(frame);
    };
    const frame = (now: number) => {
      raf = 0;
      if (now - lastDraw < 1000 / FOG.fps - 2) return next();
      lastDraw = now;
      next();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      frames++;
      if (now - fpsAt >= 1000) {
        onFps?.((frames * 1000) / (now - fpsAt));
        frames = 0;
        fpsAt = now;
      }
      const { palette, fallback } = opts.current;
      const key = (palette ?? []).join() + fallback;
      if (key !== colorsKey) {
        colorsKey = key;
        cols = fogColors(palette, fallback);
      }
      const calm = still.matches;
      an.getFloatFrequencyData(bins);
      const range = an.maxDecibels - an.minDecibels;
      let lo = 0;
      for (let b = bLo; b <= bHi; b++) {
        const v = Math.max(0, Math.min(1, (bins[b] - an.minDecibels) / range || 0));
        lo += v * v;
      }
      bass += (lo / (bHi - bLo + 1) - bass) * Math.min(1, dt * 10);
      const b = calm ? 0 : Math.min(1, bass * 1.4);
      if (!calm) t += dt;
      const p = opts.current.pulse?.current;
      if (p) p.style.transform = calm ? "" : `scale(${(1 + 0.035 * b).toFixed(4)})`;

      smoke(b);
      const W = cv.width;
      const H = cv.height;
      const dpr = window.devicePixelRatio || 1;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.globalAlpha = 1;
      g.drawImage(buf, 0, 0, W, H);
      // fine static grain: breaks the 8-bit banding of the stretched gradients (one pattern fill)
      g.fillStyle = grain;
      g.fillRect(0, 0, W, H);
      // dust floating up, a little faster on the bass
      g.fillStyle = "#ffffff";
      g.beginPath();
      for (let i = 0; i < N; i++) {
        if (!calm) {
          py[i] -= pv[i] * dt * (1 + 1.5 * b);
          px[i] += Math.sin(t * 0.7 + i) * 0.0006;
          if (py[i] < -0.02) {
            py[i] = 1.02;
            px[i] = Math.random();
          }
        }
        const x = px[i] * W;
        const y = py[i] * H;
        const r = ps[i] * dpr;
        g.moveTo(x + r, y);
        g.arc(x, y, r, 0, Math.PI * 2);
      }
      g.globalAlpha = 0.35;
      g.fill();
      g.globalAlpha = 1;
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
      buf.width = buf.height = 0;
      noise.width = noise.height = 0;
    };
  }, [onFps]);

  return (
    <>
      <canvas ref={ref} className="absolute inset-0 h-full w-full" />
      {/* vignette: static CSS, costs nothing per frame */}
      <div className="pointer-events-none absolute inset-0" style={{ background: "radial-gradient(ellipse at center, transparent 45%, rgba(0,0,0,0.65) 100%)" }} />
    </>
  );
}
