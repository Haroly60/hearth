// «Волна» and «Обложка» without WebGL2 (an old video card, a driver that gave up): the same pictures of fewer dots on the
// plain canvas. Such computers draw everything with the processor, so there are ≈ 1500 dots and no relief.
import type { Env } from "./scene";
import { clamp01, mixn, smooth, stageDiameter } from "./scene";
import { css, type RGB } from "./tones";

export const PLAIN = { coverDots: 40, waveRows: 30, waveStep: 34 };

/** the bass a moment ago, for what runs over the picture */
export function makeEcho(seconds: number) {
  const old = new Float32Array(Math.ceil(seconds * 30) + 1);
  let acc = 0;
  return {
    step(dt: number, bass: number) {
      for (acc += dt; acc >= 1 / 30; acc -= 1 / 30) {
        old.copyWithin(1, 0);
        old[0] = bass;
      }
    },
    /** k: 0 = now … 1 = `seconds` ago */
    at: (k: number) => old[Math.round(clamp01(k) * (old.length - 1))],
  };
}

function dot(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.moveTo(x + r, y);
  g.arc(x, y, r, 0, 6.2832);
}

/** `px`: n × n, rgb = the colour of a dot, a = its light (dotcover.plate) */
export function plainCover(e: Env, px: Uint8Array, n: number, echo: ReturnType<typeof makeEcho>, shown: number) {
  const { g, W, H } = e;
  const S = stageDiameter(W, H) * 0.7 * (1 + 0.025 * e.swell);
  const N = PLAIN.coverDots;
  const step = S / N;
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const u = (i + 0.5) / N;
      const v = (j + 0.5) / N;
      const at = (Math.floor(v * n) * n + Math.floor(u * n)) * 4;
      const x = u * 2 - 1;
      const y = v * 2 - 1;
      const lum = px[at + 3] / 255;
      const ink = e.dark ? lum : 1 - lum;
      const r = Math.hypot(x, y) / 1.414;
      let size = (0.1 + 0.9 * ink ** 0.85) * (0.84 + 0.12 * e.energy + 0.1 * e.level) * (1 + echo.at(r) * 0.4);
      size *= smooth(r - 0.15, r + 0.05, shown * 1.2); // a new picture comes from the middle
      size *= mixn(1, smooth(0.14, 0.46, Math.hypot(x * 0.8, y * 1.15)), e.label);
      const rad = step * Math.min(0.46, 0.5 * size);
      if (rad < 0.3) continue;
      g.globalAlpha = clamp01(0.35 + 0.75 * size);
      g.fillStyle = `rgb(${px[at]},${px[at + 1]},${px[at + 2]})`;
      g.beginPath();
      dot(g, W / 2 + (x * S) / 2, H / 2 + (y * S) / 2, rad);
      g.fill();
    }
  g.globalAlpha = 1;
}

/** `far`, `near`, `horizon`: as in wave.ts; one fill per level of light */
export function plainWave(e: Env, t: number, colour: RGB, o: { far: number; near: number; horizon: number }, echo: ReturnType<typeof makeEcho>) {
  const { g, W, H } = e;
  const LEVELS = 6;
  const paths = Array.from({ length: LEVELS }, () => new Path2D());
  const hor = H * o.horizon;
  const down = H - hor;
  for (let row = 0; row < PLAIN.waveRows; row++) {
    const p = row / (PLAIN.waveRows - 1);
    const z = o.near * (o.far / o.near) ** p;
    const conv = z ** -0.62;
    const run = echo.at(p);
    const amp = 0.34 + 0.2 * e.energy + 0.18 * e.level + 0.95 * run * mixn(1, 0.55, p);
    const fade = 1 - smooth(0.72, 1, p);
    const half = Math.ceil(W / 2 / (PLAIN.waveStep * conv)) + 1;
    for (let c = -half; c <= half; c++) {
      const x = (c + (row % 2) * 0.5) * PLAIN.waveStep;
      const qx = (x / 190) * z ** 0.38;
      const qy = z * 1.5;
      const a = 0.5 + 0.5 * Math.sin(qy * 1.15 + qx * 0.42 - t * 0.62 + Math.sin(qx * 0.9 + t * 0.1) * (1 + e.novelty));
      const b = 0.5 + 0.5 * Math.sin(qy * 0.7 - qx * 0.8 - t * 0.41);
      const h = (a ** 1.7 * 0.62 + b * 0.38) * amp;
      const y = hor + (1.12 * down - h * down * 0.34) / z - (1.12 * down) / o.far;
      const crest = clamp01(h / Math.max(amp, 0.2));
      const v = clamp01(0.16 + 0.75 * crest * crest + 0.22 * run);
      const light = clamp01(0.1 + 0.95 * v) * fade * smooth(0, 60, H - y);
      if (light < 0.04) continue;
      const r = 0.6 + PLAIN.waveStep * 0.2 * v ** 0.8 * z ** -0.6;
      const path = paths[Math.min(LEVELS - 1, Math.floor(light * LEVELS))];
      const sx = W / 2 + x * conv;
      path.moveTo(sx + r, y);
      path.arc(sx, y, r, 0, 6.2832);
    }
  }
  g.fillStyle = css(colour);
  paths.forEach((path, i) => {
    g.globalAlpha = (i + 0.7) / LEVELS;
    g.fill(path);
  });
  g.globalAlpha = 1;
}
