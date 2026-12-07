// «Поток» tab: the «Точки» dot field at the sides of the sphere — it shows through from the page edges and
// fades out towards the sphere. Accent colour, 15 FPS, a very slow drift; the bass swells it a little, only
// while «Поток» plays. prefers-reduced-motion: drawn once, static. Lives only on this tab (unmounted with it).
import { useEffect, useRef } from "react";

import { stillMotion } from "../lib/motion";
import { engine } from "../player/engine";
import { sphereDiameter } from "./FlowSphere";
import { dotNoise } from "./nowplaying/dotfield";

export const DOTS = {
  fps: 15,
  /** css px between dots (as in the visualizer) */
  step: 18,
  /** drift speed vs the visualizer's «Точки» */
  drift: 0.25,
  /** bass swell of the dot radius, 0…1 (the visualizer uses 0.7) */
  swell: 0.15,
  /** clear zone around the sphere, in sphere radii */
  clear: 1.06,
  /** alpha of the brightest dots */
  alpha: 0.85,
  /** px at the top / bottom of the box where the field fades out (no hard edge) */
  edge: 70,
};
const LEVELS = 5;

/** `sphereX` / `sphereD`: centre (css px from the left) and diameter of the sphere: the dots keep clear of it */
export function FlowDots({ playing, sphereX, sphereD }: { playing: boolean; sphereX?: number; sphereD?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef(playing);
  live.current = playing;
  const sphere = useRef({ x: sphereX, d: sphereD });
  sphere.current = { x: sphereX, d: sphereD };

  useEffect(() => {
    const cv = ref.current!;
    const g = cv.getContext("2d")!;
    const still = stillMotion;
    const bins = new Float32Array(engine.viz.frequencyBinCount);
    const binHz = engine.ctx.sampleRate / engine.viz.fftSize;
    const bLo = Math.max(1, Math.floor(30 / binHz));
    const bHi = Math.ceil(150 / binHz);
    let cap = 0;
    let dx = new Float32Array(0);
    let dy = new Float32Array(0);
    let dr = new Float32Array(0);
    let dk = new Uint8Array(0);
    let W = 0;
    let H = 0;
    let dpr = 1;
    let accent = "";
    let raf = 0;
    let lastDraw = 0;
    let lastColor = 0;
    let bass = 0;

    const readAccent = () => {
      const a = getComputedStyle(document.documentElement).getPropertyValue("--h-accent").trim() || "#c9c3b6";
      const changed = a !== accent;
      accent = a;
      return changed;
    };

    const draw = (t: number) => {
      const step = DOTS.step * dpr;
      const need = (Math.ceil(W / step) + 1) * (Math.ceil(H / step) + 1);
      if (need > cap) {
        cap = need;
        dx = new Float32Array(cap);
        dy = new Float32Array(cap);
        dr = new Float32Array(cap);
        dk = new Uint8Array(cap);
      }
      const sp = sphere.current;
      const cx = sp.x != null ? sp.x * dpr : W / 2;
      const cy = H / 2;
      const clear = ((sp.d ?? sphereDiameter(W / dpr, H / dpr)) / 2) * DOTS.clear * dpr;
      const far = Math.max(cx, W - cx, 1); // full strength at the farther page edge
      const swell = 1 + DOTS.swell * Math.min(1, bass * 1.4);
      const edge = DOTS.edge * dpr;
      let n = 0;
      for (let y = (H % step) / 2; y < H; y += step) {
        const ev = Math.min(1, y / edge, (H - y) / edge);
        if (ev <= 0) continue;
        for (let x = (W % step) / 2; x < W; x += step) {
          const d = Math.hypot(x - cx, y - cy);
          if (d < clear) continue;
          const e = Math.min(1, (d - clear) / (far - clear * 0.6));
          let v = Math.pow(e, 1.6) * (0.3 + 0.7 * dotNoise(x / dpr, y / dpr, t)) * ev;
          if (v < 0.03) continue;
          v = Math.min(1, v);
          dx[n] = x;
          dy[n] = y;
          dr[n] = Math.min(step * 0.4, (0.9 + 4.4 * v * swell) * dpr);
          dk[n] = Math.min(LEVELS - 1, Math.floor(v * LEVELS));
          n++;
        }
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, cv.width, cv.height);
      g.fillStyle = accent;
      for (let k = 0; k < LEVELS; k++) {
        g.globalAlpha = ((k + 0.7) / LEVELS) * DOTS.alpha;
        g.beginPath();
        for (let i = 0; i < n; i++) {
          if (dk[i] !== k) continue;
          g.moveTo(dx[i] + dr[i], dy[i]);
          g.arc(dx[i], dy[i], dr[i], 0, Math.PI * 2);
        }
        g.fill();
      }
      g.globalAlpha = 1;
    };

    const resize = () => {
      dpr = window.devicePixelRatio || 1;
      const r = cv.getBoundingClientRect();
      W = Math.max(1, Math.round(r.width * dpr));
      H = Math.max(1, Math.round(r.height * dpr));
      cv.width = W;
      cv.height = H;
      readAccent();
      draw(still.matches ? 0 : (performance.now() / 1000) * DOTS.drift);
    };

    const frame = (now: number) => {
      raf = 0;
      if (document.hidden) return;
      if (still.matches) {
        // static field: redraw only when the accent changes
        if (now - lastColor > 1000) {
          lastColor = now;
          if (readAccent()) draw(0);
        }
        raf = requestAnimationFrame(frame);
        return;
      }
      raf = requestAnimationFrame(frame);
      if (now - lastDraw < 1000 / DOTS.fps - 2) return;
      const dt = Math.min(0.2, (now - lastDraw) / 1000);
      lastDraw = now;
      if (now - lastColor > 1000) {
        lastColor = now;
        readAccent();
      }
      if (live.current) {
        engine.viz.getFloatFrequencyData(bins);
        const range = engine.viz.maxDecibels - engine.viz.minDecibels;
        let lo = 0;
        for (let b = bLo; b <= bHi; b++) {
          const v = Math.max(0, Math.min(1, (bins[b] - engine.viz.minDecibels) / range || 0));
          lo += v * v;
        }
        bass += (lo / (bHi - bLo + 1) - bass) * Math.min(1, dt * 8);
      } else bass += (0 - bass) * Math.min(1, dt * 4);
      draw((now / 1000) * DOTS.drift);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    const onVis = () => {
      cancelAnimationFrame(raf);
      raf = document.hidden ? 0 : requestAnimationFrame(frame);
    };
    document.addEventListener("visibilitychange", onVis);
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      cv.width = cv.height = 0;
    };
  }, []);

  return <canvas ref={ref} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />;
}
