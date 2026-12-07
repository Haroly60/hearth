// «Орбита»: the covers themselves. What plays now is in the middle, the history goes round it on three tilted orbits:
// recent close and fast, old far and slow. When the track changes, its cover leaves the middle for the inner orbit.
import { clamp01, type Env, mixn, mulberry32, type Scene, smooth, sortByDepth, stageDiameter } from "./scene";
import { css, toRgb } from "./tones";

export const ORBIT = {
  /** edge of the middle cover, share of the scene's side */
  middle: 0.34,
  /** rings: share of the covers, radius (in sides of the scene), edge of a cover, tilt to the viewer and sideways (rad), speed */
  rings: [
    { share: 0.22, r: 0.4, size: 0.145, tilt: 0.5, roll: -0.12, v: 1 },
    { share: 0.34, r: 0.6, size: 0.115, tilt: 0.4, roll: 0.15, v: 0.62 },
    { share: 0.44, r: 0.82, size: 0.088, tilt: 0.4, roll: -0.05, v: 0.4 },
  ],
  /** rad/s of the inner ring */
  stopped: 0.035,
  playing: 0.12,
  /** the rings' centre above the middle, share of the height: the near half takes more room than the far one */
  lift: 0.045,
  camera: 2.5,
  dust: 90,
};

/** how many covers the inner ring has */
export const innerCount = (n: number) => Math.round(n * ORBIT.rings[0].share);
export const middleSide = (w: number, h: number) => stageDiameter(w, h) * ORBIT.middle;

export function makeOrbit(n: number): Scene {
  const rnd = mulberry32(11);
  let left = n;
  const sizes = ORBIT.rings.map((r, i) => {
    const c = i === ORBIT.rings.length - 1 ? left : Math.round(n * r.share);
    left -= c;
    return c;
  });
  // places by age: the most recent covers fill the inner ring. Uneven gaps and a little height off the ring's plane
  const seats = sizes.flatMap((c, ring) =>
    Array.from({ length: c }, (_, k) => ({ ring, a: ((k + (rnd() - 0.5) * 0.45) / c) * Math.PI * 2, up: (rnd() - 0.5) * 0.07, out: 1 + (rnd() - 0.5) * 0.12, size: 0.86 + rnd() * 0.28 })),
  );
  const dust = Array.from({ length: ORBIT.dust }, () => ({ a: rnd() * 6.283, r: 0.28 + rnd() * 0.75, up: (rnd() - 0.5) * 0.3, p: rnd() * 6.28, s: 0.5 + rnd() }));
  const sx = new Float32Array(n);
  const sy = new Float32Array(n);
  const sz = new Float32Array(n);
  const ss = new Float32Array(n);
  const sw = new Float32Array(n);
  const order = Array.from({ length: n }, (_, i) => i);
  const turn = ORBIT.rings.map((_, i) => i * 1.3);
  let seatOf: number[] | null = null;
  let t = 0;

  /** a point of a ring's plane (angle, radius in px, height) on the screen */
  const put = (e: Env, ring: number, a: number, r: number, up: number, wide: number) => {
    const o = ORBIT.rings[ring];
    const tilt = o.tilt + e.motion * (0.025 * Math.sin(t * 0.13 + ring * 2) + 0.03 * e.mid);
    const x = Math.cos(a) * r * wide;
    const z = Math.sin(a) * r;
    const y = z * Math.sin(tilt) - up;
    const depth = (z * Math.cos(tilt)) / (stageDiameter(e.W, e.H) * 0.9); // ≈ −1…1
    const k = ORBIT.camera / (ORBIT.camera - depth);
    const cr = Math.cos(o.roll);
    const sr = Math.sin(o.roll);
    return { x: e.W / 2 + (x * cr - y * sr) * k, y: e.H * (0.5 - ORBIT.lift) + (x * sr + y * cr) * k, z: depth, k };
  };

  return {
    canSwap: (i) => sz[i] < 0.1,
    draw(e) {
      const { g, W, H, dt } = e;
      const d = stageDiameter(W, H);
      // a tile's seat never changes: its age at the first frame picks the ring, so recent = inner
      seatOf ??= Array.from({ length: n }, (_, i) => i)
        .sort((a, b) => e.tiles.age[a] - e.tiles.age[b])
        .reduce<number[]>((m, tile, place) => ((m[tile] = place), m), []);
      t += dt * e.speed * (0.5 + 0.5 * e.energy);
      const v = mixn(ORBIT.stopped, ORBIT.playing, e.energy) * e.speed * (1 + 0.6 * e.level * e.motion);
      ORBIT.rings.forEach((r, i) => (turn[i] = (turn[i] + v * r.v * dt) % (Math.PI * 2)));
      const wide = Math.max(0.72, Math.min(1.35, (W * 0.47) / (d * 0.86))); // a wide page gets wide orbits
      const breath = 1 + e.motion * 0.02 * e.swell;

      for (let i = 0; i < n; i++) {
        const s = seats[seatOf[i]];
        const o = ORBIT.rings[s.ring];
        const ph = e.tiles.seed[i] * 6.283;
        const p = put(e, s.ring, s.a + turn[s.ring], d * o.r * s.out * breath * (1 - 0.06 * e.gather), d * (s.up + e.motion * 0.008 * Math.sin(t * 0.8 + ph)), wide);
        sx[i] = p.x;
        sy[i] = p.y;
        sz[i] = p.z;
        ss[i] = d * o.size * s.size * p.k ** 1.6 * (0.85 + 0.15 * e.tiles.vis[i]);
        // covers turn a little with the orbit, like cards standing on it
        sw[i] = 1 - 0.3 * Math.abs(Math.cos(s.a + turn[s.ring])) ** 3;
      }
      sortByDepth(order, sz);

      halo(e, d);
      traces(e, d, wide, breath, false);
      if (e.dust) motes(e, d, wide, false);
      covers(e, false);
      middle(e, d, wide);
      traces(e, d, wide, breath, true);
      if (e.dust) motes(e, d, wide, true);
      covers(e, true);
      g.globalAlpha = 1;
    },
    free() {},
  };

  function covers(e: Env, front: boolean) {
    const half = (middleSide(e.W, e.H) / 2) * 1.05;
    for (const i of order) {
      if (sz[i] >= 0 !== front) continue;
      const h = ss[i];
      const w = h * sw[i];
      let a = mixn(0.14, 1, smooth(-0.95, 0.5, sz[i]));
      if (front) {
        // nothing hides what plays now: a cover that would cross it is almost gone there
        const over = Math.max(Math.abs(sx[i] - e.W / 2) - half - w / 2, Math.abs(sy[i] - e.H / 2) - half - h / 2);
        a *= mixn(0.12, 1, smooth(-h * 0.5, h * 0.12, over));
      }
      a *= smooth(-h * 0.3, h * 0.5, sy[i]) * smooth(e.H + h * 0.3, e.H - h * 0.5, sy[i]);
      e.tiles.draw(e.g, i, sx[i] - w / 2, sy[i] - h / 2, w, h, a, 0);
    }
  }

  /** the light of the middle cover on the space around it */
  function halo(e: Env, d: number) {
    const { g, W, H } = e;
    const c = toRgb(e.tones[1]).join(",");
    const r = d * (0.5 + 0.03 * e.swell);
    const a = 0.16 + 0.08 * e.energy + 0.12 * e.bass + 0.12 * e.flare;
    const grd = g.createRadialGradient(W / 2, H / 2, d * 0.08, W / 2, H / 2, r);
    grd.addColorStop(0, `rgba(${c},${a.toFixed(3)})`);
    grd.addColorStop(0.5, `rgba(${c},${(a * 0.36).toFixed(3)})`);
    grd.addColorStop(1, `rgba(${c},0)`);
    g.globalAlpha = 1;
    g.fillStyle = grd;
    g.fillRect(W / 2 - r, H / 2 - r, r * 2, r * 2);
  }

  /** the orbits as thin lines, brighter where they come near; a strong hit sends a wave outwards along them */
  function traces(e: Env, d: number, wide: number, breath: number, front: boolean) {
    const { g } = e;
    g.lineWidth = 1;
    g.strokeStyle = css(e.tones[2]);
    ORBIT.rings.forEach((o, ring) => {
      const wave = e.flare * Math.exp(-(((1 - e.flare) * 3.2 - ring) ** 2) * 1.6);
      g.globalAlpha = (front ? 0.2 : 0.08) + 0.06 * e.mid + 0.35 * wave;
      g.beginPath();
      const half = 36;
      for (let k = 0; k <= half; k++) {
        const p = put(e, ring, (front ? 0 : Math.PI) + (k / half) * Math.PI, d * o.r * breath * (1 - 0.06 * e.gather), 0, wide);
        if (k) g.lineTo(p.x, p.y);
        else g.moveTo(p.x, p.y);
      }
      g.stroke();
    });
  }

  function motes(e: Env, d: number, wide: number, front: boolean) {
    const { g } = e;
    g.fillStyle = css(e.dark ? [0.9, e.tones[2][1] * 0.6, e.tones[2][2] * 0.6] : e.tones[0]);
    for (const m of dust) {
      const ring = m.r < 0.5 ? 0 : m.r < 0.72 ? 1 : 2;
      const p = put(e, ring, m.a + turn[ring] * 1.15, d * m.r, d * m.up * 0.5, wide);
      if (p.z >= 0 !== front) continue;
      const wake = Math.max(0, Math.sin(t * 1.4 + m.p * 5));
      g.globalAlpha = clamp01((0.14 + 0.1 * e.energy + 0.75 * e.high * wake * wake) * (0.6 + 0.4 * p.z));
      g.beginPath();
      g.arc(p.x, p.y, m.s * p.k * (1 + 0.8 * e.high * wake), 0, Math.PI * 2);
      g.fill();
    }
  }

  /** what plays now; on a change the old cover goes out to the inner orbit while the new one comes up */
  function middle(e: Env, d: number, wide: number) {
    const { g, W, H } = e;
    const { img, was, k } = e.now;
    const side = d * ORBIT.middle * (1 + 0.035 * e.swell);
    const card = (im: HTMLImageElement | null, x: number, y: number, s: number, a: number) => {
      if (a <= 0.004) return;
      if (!im) return e.tiles.drawMark(g, x - s / 2, y - s / 2, s, a);
      g.save();
      g.globalAlpha = a;
      g.beginPath();
      g.roundRect(x - s / 2, y - s / 2, s, s, s * 0.045);
      g.clip();
      g.imageSmoothingQuality = "high";
      g.drawImage(im, x - s / 2, y - s / 2, s, s);
      g.restore();
      g.globalAlpha = a * 0.16;
      g.strokeStyle = css(e.tones[2]);
      g.lineWidth = 1;
      g.beginPath();
      g.roundRect(x - s / 2, y - s / 2, s, s, s * 0.045);
      g.stroke();
    };
    if (k < 1 && was) {
      const q = smooth(0, 1, k);
      const to = put(e, 0, Math.PI * 1.22 + turn[0] * 0.2, d * ORBIT.rings[0].r, 0, wide);
      card(was, mixn(W / 2, to.x, q), mixn(H / 2, to.y, q) - Math.sin(q * Math.PI) * d * 0.05, side * mixn(1, 0.34, q), 1 - smooth(0.55, 1, k));
    }
    const up = smooth(0.12, 0.8, k);
    card(img, W / 2, H / 2, side * mixn(0.86, 1, up), was || k < 1 ? up : 1);
  }
}
