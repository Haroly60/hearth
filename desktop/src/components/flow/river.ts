// «Течение»: no ball. A wide current of smoke crosses the page and flows round the middle; covers and dust drift in it,
// the far ones small and dim behind the smoke, a few near ones before it. Everything moves one way, nothing turns.
import { clamp01, type Env, mixn, mulberry32, type Scene, smooth, sortByDepth, stageDiameter } from "./scene";
import { css } from "./tones";
import { makeVolume, TOP_QUALITY } from "./volume";

export const RIVER = {
  /** css px/s of the nearest covers, stopped and playing */
  stopped: 5,
  playing: 17,
  /** cover edge, shares of the scene's side: the farthest and the nearest */
  small: 0.06,
  big: 0.19,
  /** the clear middle, share of the height */
  clear: 0.21,
  dust: 130,
};

export function makeRiver(n: number): Scene {
  const vol = makeVolume("river");
  const rnd = mulberry32(5);
  // x along the current, y across it: low-discrepancy, so covers do not bunch up
  const lane = Array.from({ length: n }, (_, i) => ({ x: (i * 0.618034 + rnd() * 0.04) % 1, y: ((i * 0.754878 + 0.13) % 1) * 2 - 1, d: rnd() }));
  const dust = Array.from({ length: RIVER.dust }, () => ({ x: rnd(), y: rnd() * 2 - 1, z: rnd(), p: rnd() * 6.28 }));
  const x = Float32Array.from(lane, (l) => l.x);
  const sx = new Float32Array(n);
  const sy = new Float32Array(n);
  const sz = new Float32Array(n);
  const ss = new Float32Array(n);
  const sa = new Float32Array(n);
  const off = new Float32Array(n); // px a cover has stepped aside for its neighbours
  const order = Array.from({ length: n }, (_, i) => i);
  let t = 40;
  let ready = false;

  /** where the current carries a point that would be at (px, y) with nothing in the way; y in −1…1 */
  const bend = (e: Env, px: number, y: number, z: number, clear: number) => {
    const u = (px - e.W / 2) / e.H;
    const wave = 0.1 * Math.sin(u * 1.55 - t * 0.045 + z * 0.7) + 0.045 * Math.sin(u * 3.3 + t * 0.06);
    const around = Math.exp((-u * u) / (clear * clear * 2.6));
    const yy = y * 0.36;
    const c = clear * 1.12;
    return e.H * (0.5 - wave * (1 - 0.6 * around) * 0.9 - Math.sign(yy) * Math.sqrt(yy * yy + c * c * around));
  };

  return {
    // far, dim ones change where they are; the rest fades through nothing anyway, but not while it is in the middle of the page
    canSwap: (i) => sz[i] < 0.45 || sa[i] < 0.35,
    draw(e) {
      const { g, W, H, dt } = e;
      const d = stageDiameter(W, H);
      const v = mixn(RIVER.stopped, RIVER.playing, e.energy) * e.speed * (1 + 0.5 * e.level * e.motion);
      t += dt * e.speed * (0.5 + 0.8 * e.energy + e.motion * (0.8 * e.mid + 0.5 * e.level));
      const pad = d * RIVER.big;
      const span = W + pad * 2;
      for (let i = 0; i < n; i++) {
        const l = lane[i];
        // recent covers are near; the age drifts, so a cover sinks into the smoke as it gets old
        const z = clamp01(1 - e.tiles.age[i] * 0.94 + (l.d - 0.5) * 0.12);
        sz[i] = z;
        x[i] = (((x[i] - (v * dt * mixn(0.28, 1, z * z)) / span) % 1) + 1) % 1;
        const px = x[i] * span - pad;
        const ph = e.tiles.seed[i] * 6.283;
        const s = d * mixn(RIVER.small, RIVER.big, z ** 1.7);
        sx[i] = px;
        sy[i] = bend(e, px, l.y, z, RIVER.clear + (s / H) * 0.36) + e.motion * H * 0.008 * Math.sin(t * 0.5 + ph) - e.swell * 3 * z * Math.sign(l.y) + off[i];
        ss[i] = s * (0.88 + 0.12 * e.tiles.vis[i]) * (1 + 0.025 * e.swell * z);
        const ends = smooth(-pad * 0.5, pad * 1.1, px) * smooth(W + pad * 0.5, W - pad * 1.1, px);
        const tb = smooth(-s * 0.1, s * 0.6, sy[i]) * smooth(H + s * 0.1, H - s * 0.6, sy[i]);
        sa[i] = mixn(0.2, 0.96, z) * ends * tb;
      }
      apart(dt);
      if (!ready) {
        order.sort((a, b) => sz[a] - sz[b]);
        ready = true;
      }
      sortByDepth(order, sz);

      const covers = (near: boolean) => {
        for (const i of order) {
          if (sz[i] >= 0.5 !== near) continue;
          const s = ss[i];
          // a slight lean that follows the current
          const a = e.motion * 0.05 * Math.sin(t * 0.22 + e.tiles.seed[i] * 6.283);
          const c = Math.cos(a) * e.dpr;
          const q = Math.sin(a) * e.dpr;
          g.setTransform(c, q, -q, c, sx[i] * e.dpr, sy[i] * e.dpr);
          e.tiles.draw(g, i, -s / 2, -s / 2, s, s, sa[i], 0);
        }
        g.setTransform(e.dpr, 0, 0, e.dpr, 0, 0);
      };
      covers(false);
      if (e.dust) drift(e, v, false);
      if (e.fog) {
        vol.setQuality(e.quality);
        vol.paint({ t, bass: e.bass * e.motion, mid: e.mid * e.motion, level: e.level, gather: e.gather, flare: e.flare, yaw: 0, lag: 0, tones: e.tones, aspect: W / H, clear: RIVER.clear });
        g.globalAlpha = 1;
        g.imageSmoothingQuality = e.quality === TOP_QUALITY ? "high" : "medium";
        g.drawImage(vol.cv, 0, 0, W, H);
      }
      covers(true);
      if (e.dust) drift(e, v, true);
      g.globalAlpha = 1;
    },
    free: () => vol.free(),
  };

  /** covers of about the same depth make way for each other, slowly: near ones move faster and would pile up */
  function apart(dt: number) {
    const k = Math.min(1, dt * 0.9);
    for (let i = 0; i < n; i++) off[i] *= 1 - Math.min(1, dt * 0.12);
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        const room = (ss[i] + ss[j]) * 0.56;
        const dx = Math.abs(sx[i] - sx[j]);
        const dy = sy[i] - sy[j];
        if (dx >= room || Math.abs(dy) >= room || Math.abs(sz[i] - sz[j]) > 0.5) continue;
        const push = (room - Math.abs(dy)) * smooth(room, room * 0.6, dx) * 0.5 * k * (dy < 0 ? -1 : 1);
        off[i] = Math.max(-90, Math.min(90, off[i] + push * (1 - sz[i] * 0.5)));
        off[j] = Math.max(-90, Math.min(90, off[j] - push * (1 - sz[j] * 0.5)));
      }
  }

  function drift(e: Env, v: number, near: boolean) {
    const { g, W, H } = e;
    g.fillStyle = css(e.dark ? [0.9, e.tones[2][1] * 0.6, e.tones[2][2] * 0.6] : e.tones[0]);
    for (const p of dust) {
      if (p.z > 0.6 !== near) continue;
      p.x = (((p.x - (v * e.dt * mixn(0.5, 1.7, p.z)) / W) % 1) + 1) % 1;
      const px = p.x * W;
      const y = bend(e, px, p.y * 1.1, p.z, RIVER.clear) + H * 0.02 * Math.sin(t * 0.5 + p.p);
      const wake = Math.max(0, Math.sin(t * (0.8 + p.z) + p.p * 3));
      const ends = smooth(0, 0.08, p.x) * smooth(1, 0.92, p.x) * smooth(0, 40, y) * smooth(H, H - 40, y);
      g.globalAlpha = ends * clamp01(0.12 + 0.22 * p.z + 0.7 * e.high * wake * wake);
      g.beginPath();
      g.arc(px, y, mixn(0.6, 1.9, p.z) * (1 + 0.8 * e.high * wake), 0, Math.PI * 2);
      g.fill();
    }
  }
}
