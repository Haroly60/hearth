// Builds the UI colour scheme from system colours (niri / palette files / Windows) or the cover,
// using Material HCT tonal palettes, then enforces WCAG contrast. Applied as CSS variables.
import { useEffect } from "react";
import { create } from "zustand";

import { usePlayer } from "../player/store";
import { activeSource, applyScheme, buildScheme, coverAccent as pickCover, type ThemePref, type ThemeSource } from "./scheme";

export type { ThemePref, ThemeSource } from "./scheme";

interface ThemeState {
  sources: ThemeSource[];
  pref: ThemePref;
  manualAccent: string;
  coverAccent: boolean;
  setSources(s: ThemeSource[]): void;
  setPref(p: ThemePref): void;
  setManualAccent(c: string): void;
  setCoverAccent(v: boolean): void;
}

const KEY = "hearth.theme.v1";
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<ThemeState>;
  } catch {
    return {};
  }
})();

export const useTheme = create<ThemeState>((set, get) => {
  const save = () => {
    try {
      const { pref, manualAccent, coverAccent } = get();
      localStorage.setItem(KEY, JSON.stringify({ pref, manualAccent, coverAccent }));
    } catch {
      /* ignore */
    }
  };
  return {
    sources: [],
    pref: saved.pref ?? "auto",
    manualAccent: saved.manualAccent ?? "#c8a26b",
    coverAccent: saved.coverAccent ?? false,
    setSources: (sources) => set({ sources }),
    setPref: (pref) => (set({ pref }), save()),
    setManualAccent: (manualAccent) => (set({ manualAccent }), save()),
    setCoverAccent: (coverAccent) => (set({ coverAccent }), save()),
  };
});

/** The theme's own accent (system colours or the manual one) — what tracks without a cover are drawn in. */
export function useBaseAccent(): string {
  return useTheme((s) => activeSource(s.sources, s.pref)?.accent ?? s.manualAccent);
}

/** Mount once: keeps CSS variables in sync with system colours, live. */
export function useThemeSync() {
  const { sources, pref, manualAccent, coverAccent, setSources } = useTheme();
  const palette = usePlayer((s) => s.queue[s.index]?.palette ?? null);

  useEffect(() => {
    const api = window.hearth?.theme;
    if (!api) return;
    api.get().then(setSources);
    return api.onUpdate(setSources);
  }, [setSources]);

  useEffect(() => {
    const src = activeSource(sources, pref);
    const base = src?.accent ?? manualAccent;
    const coverColor = coverAccent ? pickCover(palette) : null;
    applyScheme(buildScheme(coverColor ?? base, src?.neutral, src?.dark));
  }, [sources, pref, manualAccent, coverAccent, palette]);
}
