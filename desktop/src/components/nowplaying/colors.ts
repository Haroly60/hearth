// Visualizer colours come from the cover palette; make sure they read on a dark, blurred background.
export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

/** Lift too-dark / too-grey palette colours so bars stay visible. */
export function vivid(hex: string, minL = 0.58, minS = 0.35): string {
  const [h, s, l] = rgbToHsl(...hexToRgb(hex));
  return `hsl(${h.toFixed(0)} ${(Math.max(s, s > 0.06 ? minS : 0) * 100).toFixed(0)}% ${(Math.min(0.82, Math.max(l, minL)) * 100).toFixed(0)}%)`;
}

export function vizColors(palette: string[] | null | undefined, fallback: string): [string, string] {
  // colours with a hue first: a black / white field of the cover must not make grey bars
  const hued = (c: string) => {
    const [, s, l] = rgbToHsl(...hexToRgb(c));
    return s > 0.15 && l > 0.06 && l < 0.95;
  };
  const all = (palette ?? []).filter(Boolean);
  const p = [...all.filter(hued), ...all.filter((c) => !hued(c))];
  const a = p[0] ?? fallback;
  const b = p[1] ?? p[0] ?? fallback;
  return [vivid(a), vivid(b, 0.7)];
}
