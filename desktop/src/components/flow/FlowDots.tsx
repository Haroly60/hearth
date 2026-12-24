// «Поток» tab: the «Точки» dot field at the sides of the sphere — it shows through from the page edges and
// fades out towards the sphere. Accent colour (it flows to the next one), 15 FPS, a very slow drift, quicker while music
// plays; the bass swells it a little, the highs light up single dots. Animations off: drawn once, static. Lives only on
// this tab (unmounted with it).
import { useEffect, useRef } from "react";

import { stillMotion } from "../../lib/motion";
import { toHex } from "../../lib/scheme";
import { watchSight } from "../../lib/sight";
import { hexToRgb } from "../nowplaying/colors";
import { dotNoise } from "../nowplaying/dotfield";
import { ease, makeBandReader, makeEnvelopes } from "./audio";
import { stageDiameter } from "./scene";
import { css, makeGlide, type RGB, toLab } from "./tones";

export const DOTS = {
  fps: 15,
  /** nothing plays: the drift is slow, a few frames are enough (2026-12-22: Home in silence cost 15 % CPU) */
  idleFps: 6,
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
/** `edge` / `alpha`: a small box (the Home card, the podium) fades out sooner and is fainter */
export function FlowDots({
  playing,
  sphereX,
  sphereD,
  react,
  edge = DOTS.edge,
  alpha = DOTS.alpha,
}: {
  playing: boolean;
  sphereX?: number;
  sphereD?: number;
  react: { bass: number; high: number };
  edge?: number;
  alpha?: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ playing, react });
  live.current = { playing, react };
  const sphere = useRef({ x: sphereX, d: sphereD });
  sphere.current = { x: sphereX, d: sphereD };
  const look = useRef({ edge, alpha });
  look.current = { edge, alpha };

  useEffect(() => {
    const cv = ref.current!;
    const g = cv.getContext("2d")!;
    const still = stillMotion;
    const read = makeBandReader();
    const env = makeEnvelopes();
    const glide = makeGlide(1);
    const root = document.documentElement.style;
    let cap = 0;
    let dx = new Float32Array(0);
    let dy = new Float32Array(0);
    let dr = new Float32Array(0);
    let dk = new Uint8Array(0);
    let W = 0;
    let H = 0;
    let dpr = 1;
    let accent: RGB = toLab([201, 195, 182]);
    let hex = "";
    let raf = 0;
    let seen = true; // scrolled away, covered by the player screen, minimised: it stops
    let lastDraw = 0;
    let bass = 0;
    let high = 0;
    let t = 100;
    let speed = live.current.playing ? 1 : 0.35;

    /** true while the colour is on its way */
    const flow = (k: number) => {
      const h = toHex(root.getPropertyValue("--h-accent").trim()) ?? "#c9c3b6";
      if (h !== hex) {
        hex = h;
        accent = toLab(hexToRgb(h));
      }
      return glide.step([accent], k);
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
      const clear = ((sp.d ?? stageDiameter(W / dpr, H / dpr)) / 2) * DOTS.clear * dpr;
      const far = Math.max(cx, W - cx, 1); // full strength at the farther page edge
      const swell = 1 + DOTS.swell * bass;
      const edge = look.current.edge * dpr;
      let n = 0;
      for (let y = (H % step) / 2; y < H; y += step) {
        const ev = Math.min(1, y / edge, (H - y) / edge);
        if (ev <= 0) continue;
        for (let x = (W % step) / 2; x < W; x += step) {
          const d = Math.hypot(x - cx, y - cy);
          if (d < clear) continue;
          const e = Math.min(1, (d - clear) / (far - clear * 0.6));
          let v = Math.pow(e, 1.6) * (0.3 + 0.7 * dotNoise(x / dpr, y / dpr, t)) * ev;
          // the highs wake scattered dots, not the whole field
          if (high > 0.02) v *= 1 + 1.6 * high * Math.max(0, Math.sin(x * 12.9898 + y * 78.233 + t * 6));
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
      g.fillStyle = css(glide.now[0]);
      for (let k = 0; k < LEVELS; k++) {
        g.globalAlpha = ((k + 0.7) / LEVELS) * look.current.alpha;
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
      flow(1);
      draw(still.matches ? 0 : t);
    };

    // woken by a timer right before the frame it draws, not by every screen frame: a rAF loop that skipped 3 of 4
    // frames still made Chromium produce every one (2026-12-22: Home in silence 15 % CPU, with this ~2 %)
    let timer = 0;
    const later = (ms: number) => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = 0;
        raf = requestAnimationFrame(frame);
      }, Math.max(0, ms));
    };
    const frame = (now: number) => {
      raf = 0;
      if (!seen) return;
      if (still.matches) {
        // static field: redraw only when the accent changes
        lastDraw = now;
        if (flow(1)) draw(0);
        later(500);
        return;
      }
      const dt = Math.min(0.2, (now - lastDraw) / 1000);
      lastDraw = now;
      flow(ease(dt, 0.9));
      const { playing, react } = live.current;
      const h = env.step(dt, playing ? read() : null);
      bass = Math.min(1.2, h.bass * react.bass);
      high = Math.min(1.2, h.high * react.high);
      speed += ((playing ? 1 : 0.35) - speed) * ease(dt, 1.5);
      t += dt * DOTS.drift * speed;
      draw(t);
      // quiet (nothing plays, the swell has settled): fewer frames
      const quiet = !playing && bass < 0.01 && high < 0.01 && speed < 0.4;
      later(1000 / (quiet ? DOTS.idleFps : DOTS.fps) - (performance.now() - now));
    };

    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    raf = requestAnimationFrame(frame);
    const unwatch = watchSight(cv, (now) => {
      seen = now;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      raf = seen ? requestAnimationFrame(frame) : 0;
    });
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      ro.disconnect();
      unwatch();
      cv.width = cv.height = 0;
    };
  }, []);

  return <canvas ref={ref} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />;
}
