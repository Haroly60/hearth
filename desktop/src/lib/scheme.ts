// Pure colour-scheme maths (no DOM state, no player): Material HCT tonal palettes + WCAG contrast.
import { argbFromHex, hexFromArgb, Hct, TonalPalette } from "@material/material-color-utilities";

export interface ThemeSource {
  id: "niri" | "wal" | "wallust" | "matugen" | "windows";
  label: string;
  accent: string;
  accent2?: string;
  neutral?: string;
  dark: boolean | null;
  mtimeMs: number;
}

export type ThemePref = "auto" | "niri" | "palette" | "windows" | "manual";

/** CSS colour string (#rgb, #rrggbbaa, rgb(), hsl(), names) -> #rrggbb. */
const probe = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
export function toHex(css: string | undefined | null): string | null {
  if (!css) return null;
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(css)) return css.slice(0, 7).toLowerCase();
  if (!probe) return null;
  probe.fillStyle = "#000";
  probe.fillStyle = css;
  const v = String(probe.fillStyle);
  if (v.startsWith("#")) return v.slice(0, 7);
  const m = v.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return m ? "#" + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("") : null;
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export interface Scheme {
  bg: string;
  surface: string;
  surface2: string;
  surface3: string;
  fg: string;
  muted: string;
  faint: string;
  accent: string;
  accentFg: string;
  danger: string;
  dark: boolean;
}

/** Pick a tone of `pal` that reaches `min` contrast against `against`, moving away from it. */
function toneFor(pal: TonalPalette, start: number, against: string, min: number, dark: boolean): string {
  let t = start;
  for (let i = 0; i < 40; i++) {
    const c = hexFromArgb(pal.tone(t));
    if (contrast(c, against) >= min) return c;
    t += dark ? 2 : -2;
    if (t < 0 || t > 100) break;
  }
  return dark ? "#ffffff" : "#000000";
}

const MONO = 8;

export function buildScheme(accentCss: string, neutralCss?: string | null, darkHint?: boolean | null): Scheme {
  const accent = toHex(accentCss) ?? "#c8a26b";
  const neutral = toHex(neutralCss ?? undefined);
  const a = Hct.fromInt(argbFromHex(accent));
  const n = neutral ? Hct.fromInt(argbFromHex(neutral)) : null;
  const dark = darkHint ?? (n ? n.tone < 50 : true);
  // neutrals keep the hue of the system's surface colour (or the accent), with a whisper of chroma
  const nHue = n && n.chroma > 3 ? n.hue : a.hue;
  const nChroma = Math.min(Math.max(n?.chroma ?? a.chroma / 6, 3), 9);
  const N = TonalPalette.fromHueAndChroma(nHue, nChroma);
  // a grey accent (black-and-white cover) stays grey: a forced chroma would invent a hue (grey reads as red)
  const P = a.chroma < MONO ? TonalPalette.fromHueAndChroma(nHue, Math.min(nChroma, 4)) : TonalPalette.fromHueAndChroma(a.hue, Math.max(a.chroma, 32));
  const E = TonalPalette.fromHueAndChroma(25, 70);
  const t = (pal: TonalPalette, tone: number) => hexFromArgb(pal.tone(tone));
  const bg = dark ? t(N, 5) : t(N, 98);
  const surface = dark ? t(N, 9) : t(N, 95);
  const surface2 = dark ? t(N, 14) : t(N, 91);
  const surface3 = dark ? t(N, 21) : t(N, 85);
  const fg = toneFor(N, dark ? 93 : 10, surface, 12, dark);
  const muted = toneFor(N, dark ? 72 : 35, surface2, 4.5, dark); // secondary text must stay readable on hover rows
  const faint = toneFor(N, dark ? 56 : 50, surface, 3, dark);
  // a grey accent at the usual tone is the grey of `muted`: an «on» button (shuffle, repeat) looked off on a light grey
  // cover (owner 2026-12-17, Земфира). Grey goes to the far end instead — near white / near black
  const acc = a.chroma < MONO ? toneFor(P, dark ? 97 : 8, surface2, 4.5, dark) : toneFor(P, dark ? 78 : 40, surface2, 4.5, dark);
  const accentFg = contrast(acc, t(P, dark ? 15 : 98)) >= 4.5 ? t(P, dark ? 15 : 98) : dark ? "#000000" : "#ffffff";
  const danger = toneFor(E, dark ? 75 : 40, surface, 4.5, dark);
  return { bg, surface, surface2, surface3, fg, muted, faint, accent: acc, accentFg, danger, dark };
}

export function applyScheme(s: Scheme) {
  const r = document.documentElement.style;
  const map: Record<string, string> = {
    "--h-bg": s.bg,
    "--h-surface": s.surface,
    "--h-surface-2": s.surface2,
    "--h-surface-3": s.surface3,
    "--h-fg": s.fg,
    "--h-muted": s.muted,
    "--h-faint": s.faint,
    "--h-accent": s.accent,
    "--h-accent-fg": s.accentFg,
    "--h-danger": s.danger,
  };
  for (const [k, v] of Object.entries(map)) r.setProperty(k, v);
  r.setProperty("color-scheme", s.dark ? "dark" : "light");
}

export function activeSource(sources: ThemeSource[], pref: ThemePref): ThemeSource | null {
  if (pref === "manual") return null;
  const palettes = sources.filter((s) => s.id === "wal" || s.id === "wallust" || s.id === "matugen");
  const pick = (l: ThemeSource[]) => [...l].sort((a, b) => b.mtimeMs - a.mtimeMs)[0] ?? null;
  if (pref === "niri") return sources.find((s) => s.id === "niri") ?? pick(sources);
  if (pref === "palette") return pick(palettes) ?? pick(sources);
  if (pref === "windows") return sources.find((s) => s.id === "windows") ?? pick(sources);
  // auto: whatever the user changed last (stale generator outputs lose to a fresh niri config)
  return pick(sources);
}


/** The cover colour to build the accent from: the first palette colour that has a hue. Black / white /
 * grey have none (HCT reads black as hue ≈ 0, i.e. red), so a blue cover on a black field gave a red
 * theme. null when the whole cover is greyscale → the caller keeps the theme's own accent. */
/** The accent for a cover: its colour, or for a black-and-white cover a neutral grey (owner 2026-12-05: «wenaro —
 * Этой ночью» switched the app to the system accent, blue on Windows, which the cover does not have). null only
 * without a palette. */
export function coverTheme(palette: string[] | null | undefined): string | null {
  if (!palette?.length) return null;
  return coverAccent(palette) ?? "#9a9a9a";
}

export function coverAccent(palette: string[] | null | undefined, minChroma = 16): string | null {
  for (const c of palette ?? []) {
    const hex = toHex(c);
    if (!hex) continue;
    const h = Hct.fromInt(argbFromHex(hex));
    if (h.chroma >= minChroma && h.tone >= 8 && h.tone <= 96) return hex;
  }
  return null;
}
