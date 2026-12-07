// What the «Поток» scenes hear: one reading of the analyser split into bass / mid / high / loudness, each with its own
// attack and release, so a hit swells and then settles instead of jumping. Shared by the scene and the dots.
// A band reacts mostly to what stands out from the last seconds of itself: a loud, dense track would otherwise hold
// every effect at its maximum, a quiet one would not move anything.
import { engine } from "../../player/engine";

export type BandName = "bass" | "mid" | "high" | "level";
/** Hz; seconds to rise / fall; seconds of the running average the band is compared with */
export const BANDS: Record<BandName, { lo: number; hi: number; rise: number; fall: number; avg: number }> = {
  bass: { lo: 30, hi: 150, rise: 0.05, fall: 0.42, avg: 3 },
  mid: { lo: 250, hi: 2000, rise: 0.16, fall: 0.8, avg: 4 },
  high: { lo: 4000, hi: 12000, rise: 0.04, fall: 0.3, avg: 3 },
  level: { lo: 30, hi: 12000, rise: 0.5, fall: 1.4, avg: 8 },
};
const NAMES = Object.keys(BANDS) as BandName[];

/** share of the way to the target after dt with the time constant tau: the same motion at any frame rate */
export const ease = (dt: number, tau: number) => (tau <= 0 ? 1 : 1 - Math.exp(-dt / tau));

export interface Heard {
  bass: number;
  mid: number;
  high: number;
  level: number;
  /** a bass hit well above the usual, at this frame */
  hit: boolean;
}

export function makeEnvelopes() {
  const env = { bass: 0, mid: 0, high: 0, level: 0 };
  const avg = { bass: -1, mid: -1, high: -1, level: -1 };
  let above = false;
  const heard: Heard = { ...env, hit: false };
  return {
    heard,
    /** raw: the bands now, 0…1; null = nothing plays, everything settles */
    step(dt: number, raw: Record<BandName, number> | null): Heard {
      let hit = false;
      for (const n of NAMES) {
        const b = BANDS[n];
        let want = 0;
        if (raw) {
          const v = raw[n];
          if (avg[n] < 0) avg[n] = v;
          const over = Math.max(0, v - avg[n]);
          want = Math.min(1, n === "level" ? v * 1.3 : v * 0.35 + over * 3.2);
          if (n === "bass") {
            const now = over > 0.16 && v > 0.3;
            hit = now && !above;
            above = now;
          }
          avg[n] += (v - avg[n]) * ease(dt, b.avg);
        }
        env[n] += (want - env[n]) * ease(dt, want > env[n] ? b.rise : raw ? b.fall : b.fall * 2);
        heard[n] = env[n];
      }
      if (!raw) above = false;
      heard.hit = hit;
      return heard;
    },
  };
}

/** the analyser's bands, 0…1 each */
export function makeBandReader() {
  const an = engine.viz;
  const bins = new Float32Array(an.frequencyBinCount);
  const hz = engine.ctx.sampleRate / an.fftSize;
  const span = NAMES.map((n) => [n, Math.max(1, Math.floor(BANDS[n].lo / hz)), Math.min(bins.length - 1, Math.ceil(BANDS[n].hi / hz))] as const);
  // dB fall towards the highs: their quiet range is stretched, or the highs would never count
  const gain: Record<BandName, number> = { bass: 1, mid: 1.35, high: 2.2, level: 1.6 };
  const out: Record<BandName, number> = { bass: 0, mid: 0, high: 0, level: 0 };
  return () => {
    an.getFloatFrequencyData(bins);
    const range = an.maxDecibels - an.minDecibels;
    for (const [n, lo, hi] of span) {
      let s = 0;
      for (let b = lo; b <= hi; b++) {
        const v = Math.max(0, Math.min(1, (bins[b] - an.minDecibels) / range || 0));
        s += v * v;
      }
      out[n] = Math.min(1, (s / (hi - lo + 1)) * gain[n]);
    }
    return out;
  };
}

/** A weight on a spring: follows the target with inertia and settles with barely an overshoot. */
export function makeSpring(stiffness = 70, damping = 11) {
  let x = 0;
  let v = 0;
  return {
    get x() {
      return x;
    },
    step(dt: number, target: number) {
      // small steps: a late frame must not blow the spring up
      for (let left = Math.min(dt, 0.2); left > 1e-6; left -= 0.016) {
        const h = Math.min(left, 0.016);
        v += (stiffness * (target - x) - damping * v) * h;
        x += v * h;
      }
      return x;
    },
  };
}
