// «Шар»: a glass ball with smoke inside, covers around it. The ball reads as a body by its edge (light along the rim,
// a highlight, a darker inside), not by a glow. Recent covers are close, big and bright; older ones farther out.
import { ease } from "./audio";
import { clamp01, type Env, mixn, mulberry32, type Scene, smooth, sortByDepth, stageDiameter } from "./scene";
import { css, toRgb } from "./tones";
import { BALL_CAM, BALL_EDGE, makeVolume, TOP_QUALITY } from "./volume";

export const SPHERE = {
  /** tile edge in radii of the whole scene */
  tile: 0.17,
  tiltDeg: 12.6,
  /** rad/s */
  spinStopped: 0.09,
  spinPlaying: 0.27,
  /** the ball's size on the bass, ≤ 4 % */
  pulse: 0.045,
  /** the ball's radius and how far the newest / oldest covers are, in radii of the scene */
  ball: 0.7,
  /** …the ball's radius when there are no covers: it takes their room */
  alone: 0.9,
  near: 0.84,
  far: 1,
  /** alpha of the farthest tile (nearest = 1) */
  alphaBack: 0.16,
  /** a tile changes its cover only while it is at the back (dimmed): depth z below this (−1 back … 1 front) */
  swapBelowZ: -0.35,
  motes: 54,
};
const CAM = BALL_CAM * SPHERE.ball; // in radii of the scene: one perspective for the smoke and the covers

export function makeSphere(n: number): Scene {
  const vol = makeVolume();
  const ball = n ? SPHERE.ball : SPHERE.alone;
  const rnd = mulberry32(71);
  // Fibonacci lattice, shaken: even enough to have no holes, uneven enough not to look like a grid
  const golden = Math.PI * (3 - Math.sqrt(5));
  const jit = 1.1 / Math.sqrt(n);
  const pts = Array.from({ length: n }, (_, i) => {
    const y = Math.max(-0.985, Math.min(0.985, 1 - (2 * (i + 0.5)) / n + (rnd() - 0.5) * jit));
    const r = Math.sqrt(1 - y * y);
    const a = golden * i + (rnd() - 0.5) * jit * 1.4;
    return { x: Math.cos(a) * r, y, z: Math.sin(a) * r, size: 0.86 + rnd() * 0.28 };
  });
  const motes = Array.from({ length: SPHERE.motes }, () => ({ a: rnd() * 6.28, r: 0.15 + 0.8 * Math.sqrt(rnd()), y: (rnd() * 2 - 1) * 0.8, s: 0.5 + rnd(), p: rnd() * 6.28, v: 0.5 + rnd() }));
  const sx = new Float32Array(n);
  const sy = new Float32Array(n);
  const sz = new Float32Array(n);
  const ss = new Float32Array(n);
  const order = Array.from({ length: n }, (_, i) => i);
  const tilt = (SPHERE.tiltDeg * Math.PI) / 180;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  let angle = 0;
  let fogYaw = 0;
  let fogSpin = SPHERE.spinStopped;
  let moteYaw = 0;
  let t = 40;

  return {
    canSwap: (i) => sz[i] <= SPHERE.swapBelowZ,
    draw(e) {
      const { g, W, H, dt } = e;
      const d = stageDiameter(W, H);
      const tile = Math.max(20, (SPHERE.tile * d) / 2);
      const R = (d / 2 - tile * 0.5) / (1 + 0.05);
      const cx = W / 2;
      const cy = H / 2;
      const spin = mixn(SPHERE.spinStopped, SPHERE.spinPlaying, e.energy) * e.speed;
      angle = (angle + spin * dt) % (Math.PI * 2);
      // the smoke is heavier than the glass: it catches up with the turning late and keeps on after it
      fogSpin += (spin * 1.25 - fogSpin) * ease(dt, 2.6);
      fogYaw += fogSpin * dt;
      moteYaw += spin * dt * 0.7;
      t += dt * e.speed * (0.55 + 0.75 * e.energy + e.motion * (0.9 * e.mid + 0.5 * e.level));
      const breath = 1 + SPHERE.pulse * e.swell * (0.5 + 0.5 * e.motion);
      const B = R * ball * breath * BALL_EDGE; // the outline on the screen

      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const ph = e.tiles.seed[i] * 6.283;
        const far = mixn(SPHERE.near, SPHERE.far, e.tiles.age[i]) + e.motion * 0.014 * Math.sin(t * 0.5 + ph) + 0.012 * e.swell * (1 - e.tiles.age[i]);
        const sway = e.motion * 0.03 * Math.sin(t * 0.31 + ph * 2);
        const x1 = p.x * ca + p.z * sa;
        const z1 = -p.x * sa + p.z * ca;
        const y2 = p.y * ct - z1 * st + sway;
        const z2 = p.y * st + z1 * ct; // + towards the viewer
        const k = CAM / (CAM - z2 * far);
        sx[i] = cx + x1 * far * R * k;
        sy[i] = cy - y2 * far * R * k;
        sz[i] = z2;
        ss[i] = tile * p.size * mixn(1.12, 0.74, e.tiles.age[i]) * k * (0.86 + 0.14 * e.tiles.vis[i]);
      }
      sortByDepth(order, sz);

      const tiles = (front: boolean) => {
        for (const i of order) {
          if (sz[i] >= 0 !== front) continue;
          let a = mixn(SPHERE.alphaBack, 1, (sz[i] + 1) / 2) * mixn(1, 0.72, e.tiles.age[i]);
          // a cover that crosses the ball pales away: the ball stays in sight
          const r = Math.hypot(sx[i] - cx, sy[i] - cy) / B;
          if (front) a *= mixn(0.03, 1, smooth(0.6, 1.02, r));
          const s = ss[i];
          e.tiles.draw(g, i, sx[i] - s / 2, sy[i] - s / 2, s, s, a, 0.62);
        }
      };
      tiles(false);
      if (e.glass) glassBack(e, cx, cy, B);
      if (e.fog) {
        vol.setQuality(e.quality);
        vol.paint({ t, bass: e.bass * e.motion, mid: e.mid * e.motion, level: e.level, gather: e.gather, flare: e.flare, yaw: fogYaw, lag: (fogSpin - spin) * 5, tones: e.tones });
        g.globalAlpha = 1;
        g.imageSmoothingQuality = e.quality === TOP_QUALITY ? "high" : "medium";
        g.drawImage(vol.cv, cx - B, cy - B, B * 2, B * 2);
      }
      if (e.dust) sparks(e, cx, cy, R * ball * breath);
      if (e.glass) glassFront(e, cx, cy, B);
      tiles(true);
      g.globalAlpha = 1;
    },
    free: () => vol.free(),
  };

  /** points of light in the smoke: still and faint in silence, the highs wake them one by one */
  function sparks(e: Env, cx: number, cy: number, R: number) {
    const { g } = e;
    g.fillStyle = css(e.dark ? [0.93, e.tones[2][1] * 0.5, e.tones[2][2] * 0.5] : e.tones[0]);
    for (const m of motes) {
      const a = m.a + moteYaw * m.v;
      const r = m.r * Math.sqrt(1 - m.y * m.y) * (1 - 0.45 * e.gather);
      const z = Math.sin(a) * r;
      const y = (m.y * (1 - 0.45 * e.gather) + 0.03 * Math.sin(t * 0.6 + m.p)) * 0.95;
      const k = BALL_CAM / (BALL_CAM - z);
      const wake = Math.max(0, Math.sin(t * (0.7 + m.v) + m.p));
      g.globalAlpha = clamp01((0.12 + 0.14 * e.energy + 0.75 * e.high * wake * wake) * (0.55 + 0.45 * z));
      const s = m.s * k * (0.8 + R / 420) * (1 + 0.7 * e.high * wake);
      g.beginPath();
      g.arc(cx + Math.cos(a) * r * R * k, cy - y * R * k, s, 0, Math.PI * 2);
      g.fill();
    }
  }
}

function disc(g: CanvasRenderingContext2D, x: number, y: number, r: number, fill: CanvasGradient) {
  g.globalAlpha = 1;
  g.fillStyle = fill;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}

/** behind the smoke: a faint light around the ball and its darker inside (the covers behind are seen through glass) */
function glassBack(e: Env, cx: number, cy: number, B: number) {
  const { g } = e;
  const c = toRgb(e.tones[1]).join(",");
  const halo = 0.1 + 0.07 * e.energy + 0.12 * e.bass + 0.1 * e.flare;
  const out = g.createRadialGradient(cx, cy, B * 0.96, cx, cy, B * 1.42);
  out.addColorStop(0, `rgba(${c},${halo.toFixed(3)})`);
  out.addColorStop(0.35, `rgba(${c},${(halo * 0.38).toFixed(3)})`);
  out.addColorStop(1, `rgba(${c},0)`);
  disc(g, cx, cy, B * 1.42, out);
  const dim = toRgb([e.dark ? 0.16 : 0.5, e.tones[0][1] * 0.4, e.tones[0][2] * 0.4]).join(",");
  const body = g.createRadialGradient(cx - B * 0.2, cy - B * 0.26, B * 0.1, cx, cy, B);
  body.addColorStop(0, `rgba(${dim},0.62)`);
  body.addColorStop(1, `rgba(${dim},0.8)`);
  disc(g, cx, cy, B, body);
}

/** before the smoke: light along the rim, a soft highlight from the window, light gathered on the far side */
function glassFront(e: Env, cx: number, cy: number, B: number) {
  const { g } = e;
  const hi = toRgb([0.9, e.tones[2][1] * 0.5, e.tones[2][2] * 0.5]).join(",");
  const lo = toRgb(e.tones[2]).join(",");
  const rim = g.createRadialGradient(cx, cy, B * 0.74, cx, cy, B);
  rim.addColorStop(0, `rgba(${lo},0)`);
  rim.addColorStop(0.62, `rgba(${lo},0.05)`);
  rim.addColorStop(0.93, `rgba(${lo},${(0.2 + 0.08 * e.level).toFixed(3)})`);
  rim.addColorStop(1, `rgba(${hi},0.3)`);
  disc(g, cx, cy, B, rim);
  // the highlight: wide and dim, no hard white spot
  const hx = cx - B * 0.42;
  const hy = cy - B * 0.52;
  const spot = g.createRadialGradient(hx, hy, 0, hx, hy, B * 0.42);
  spot.addColorStop(0, `rgba(${hi},0.24)`);
  spot.addColorStop(0.4, `rgba(${hi},0.08)`);
  spot.addColorStop(1, `rgba(${hi},0)`);
  disc(g, hx, hy, B * 0.42, spot);
  // the thin edge: bright towards the light and where it leaves the ball, almost gone between
  g.lineWidth = Math.max(1, B * 0.005);
  const edge = g.createLinearGradient(cx - B * 0.6, cy - B * 0.8, cx + B * 0.6, cy + B * 0.8);
  edge.addColorStop(0, `rgba(${hi},0.62)`);
  edge.addColorStop(0.42, `rgba(${hi},0.1)`);
  edge.addColorStop(0.7, `rgba(${hi},0.08)`);
  edge.addColorStop(1, `rgba(${lo},0.46)`);
  g.strokeStyle = edge;
  g.beginPath();
  g.arc(cx, cy, B - g.lineWidth / 2, 0, Math.PI * 2);
  g.stroke();
}
