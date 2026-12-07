// Colours of the «Поток» scenes: taken from the cover, held to a calm range and mixed in OKLab, where the way from
// one palette to another stays even in brightness (sRGB goes through mud or a flash).
import { hexToRgb } from "../nowplaying/colors";

export type RGB = [number, number, number];

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** sRGB 0…255 → OKLab */
export function toLab([r8, g8, b8]: RGB): RGB {
  const r = lin(r8 / 255);
  const g = lin(g8 / 255);
  const b = lin(b8 / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab → sRGB 0…255 (cut to the gamut) */
export function toRgb([L, a, b]: RGB): RGB {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => Math.round(255 * Math.max(0, Math.min(1, gam(Math.max(0, v)))))) as RGB;
}

/** shade, body and light of the mist: lightness of each, and the most chroma any of them may have (no acid) */
const LIGHTS = [0.38, 0.56, 0.73];
const MAX_CHROMA = [0.085, 0.1, 0.07];

/** Three tones (OKLab) for the mist from the cover's palette; a black-and-white cover gives a cool grey with a hint
 * of the accent. */
export function mistTones(palette: string[] | null | undefined, accent: string): RGB[] {
  const labs = (palette ?? []).filter((c) => /^#[0-9a-f]{6}/i.test(c)).map((c) => toLab(hexToRgb(c)));
  const chroma = (c: RGB) => Math.hypot(c[1], c[2]);
  const hued = labs.filter((c) => chroma(c) > 0.035 && c[0] > 0.12 && c[0] < 0.97).slice(0, 3);
  const acc = toLab(hexToRgb(accent));
  const base: RGB[] = hued.length ? hued : labs.length ? [[0.6, acc[1] * 0.35, acc[2] * 0.35 - 0.008]] : [acc];
  return LIGHTS.map((L, i) => {
    const own = base[(hued.length > 1 && i === 0 ? 1 : i === 2 ? hued.length - 1 : 0) % base.length];
    // the other colours only lean away from the main one: yellow light on magenta shade would look like a bruise
    const c: RGB = [L, (own[1] + base[0][1]) / 2, (own[2] + base[0][2]) / 2];
    const ch = chroma(c);
    const k = ch > 0 ? Math.min(MAX_CHROMA[i], Math.max(ch, hued.length ? 0.05 : 0)) / ch : 0;
    return [L, c[1] * k, c[2] * k];
  });
}

/** Colours that flow to new ones; `step` is true while they are still on the way. */
export function makeGlide(n: number) {
  const now: RGB[] = [];
  return {
    now,
    step(want: RGB[], k: number): boolean {
      if (now.length < n) {
        now.length = 0;
        for (let i = 0; i < n; i++) now.push([...want[i]]);
        return true;
      }
      let moving = false;
      for (let i = 0; i < n; i++)
        for (let j = 0; j < 3; j++) {
          const d = want[i][j] - now[i][j];
          if (Math.abs(d) < 0.0015) now[i][j] = want[i][j];
          else {
            now[i][j] += d * k;
            moving = true;
          }
        }
      return moving;
    },
  };
}

export const css = (lab: RGB, alpha = 1) => {
  const [r, g, b] = toRgb(lab);
  return `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
};
