import { describe, expect, it } from "vitest";

import { argbFromHex, Hct } from "@material/material-color-utilities";

import { activeSource, buildScheme, contrast, coverAccent, coverTheme, type ThemeSource } from "./scheme";

describe("buildScheme", () => {
  const accents = ["#7e98ce", "#ffc107", "#7fc8ff", "#ff0000", "#00ff66", "#222222", "#ffffff", "#8a2be2"];
  for (const dark of [true, false]) {
    for (const a of accents) {
      it(`meets WCAG for ${a} (${dark ? "dark" : "light"})`, () => {
        const s = buildScheme(a, dark ? "#1a1d23" : "#f4f1ea", dark);
        expect(contrast(s.fg, s.surface)).toBeGreaterThanOrEqual(12);
        expect(contrast(s.muted, s.surface2)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(s.accent, s.surface2)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(s.accentFg, s.accent)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("keeps the hue of niri's accent", () => {
    const s = buildScheme("#7e98ce", "#1a1d23", null);
    expect(s.dark).toBe(true);
    const n = parseInt(s.accent.slice(1), 16);
    expect(n & 255).toBeGreaterThan((n >> 16) & 255); // still blue-ish, not shifted to another hue
  });
});

describe("activeSource", () => {
  const src = (id: ThemeSource["id"], mtimeMs: number): ThemeSource => ({ id, label: id, accent: "#fff", dark: null, mtimeMs });
  it("auto picks the most recently changed source (stale DMS palette loses to fresh niri)", () => {
    expect(activeSource([src("matugen", 1), src("niri", 5)], "auto")?.id).toBe("niri");
    expect(activeSource([src("matugen", 9), src("niri", 5)], "auto")?.id).toBe("matugen");
  });
  it("respects explicit preference", () => {
    expect(activeSource([src("matugen", 1), src("niri", 5)], "palette")?.id).toBe("matugen");
    expect(activeSource([src("niri", 5)], "manual")).toBeNull();
  });
});

describe("coverAccent", () => {
  it("skips black / grey fields of the cover", () => {
    // «uwu» (Shiny Ruby, Lxner): blue art on black — black is the most common colour
    expect(coverAccent(["#000000", "#0f708a", "#44a3bd"])).toBe("#0f708a");
    expect(coverAccent(["#ffffff", "#7a7a7a", "#101010"])).toBeNull();
    expect(coverAccent(null)).toBeNull();
  });
});

describe("black-and-white cover", () => {
  it("gives a grey accent, not the system one", () => {
    const pal = ["#dedede", "#131313", "#c6c6c6", "#5b5b5b"];
    expect(coverTheme(pal)).toBe("#9a9a9a");
    expect(coverTheme(null)).toBeNull();
    const s = buildScheme(coverTheme(pal)!, "#1a1d23", true);
    const h = Hct.fromInt(argbFromHex(s.accent));
    expect(h.chroma).toBeLessThan(8);
  });
});

describe("a grey cover (owner 2026-12-17: shuffle on looked off on Земфира)", () => {
  it("the accent stands apart from the grey of an «off» button", () => {
    for (const dark of [true, false]) {
      const s = buildScheme(coverTheme(["#c9c9c7", "#a8a8a6", "#e3e3e1"])!, null, dark);
      expect(contrast(s.accent, s.muted)).toBeGreaterThan(1.8); // was ≈ 1.1
    }
  });
});
