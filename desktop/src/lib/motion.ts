// Animations: as the system says (Windows: Параметры → Специальные возможности → Визуальные эффекты → «Эффекты
// анимации»), or the user's own choice for Hearth. Owner 2026-12-07: a friend's visualizer and «Поток» stood still —
// the system switch is easy to have off («наилучшее быстродействие», remote desktop) and nothing told about it.
import { create } from "zustand";

import { useToast } from "./toast";

export type MotionPref = "system" | "on" | "off";
const KEY = "hearth.motion";
const mq = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
const load = (): MotionPref => {
  try {
    const v = localStorage.getItem(KEY);
    return v === "on" || v === "off" ? v : "system";
  } catch {
    return "system";
  }
};

export const systemStill = () => !!mq?.matches;
const isStill = (p: MotionPref) => p === "off" || (p === "system" && systemStill());

export const useMotion = create<{ pref: MotionPref; still: boolean; setPref(p: MotionPref): void }>((set) => ({
  pref: load(),
  still: isStill(load()),
  setPref(pref) {
    try {
      localStorage.setItem(KEY, pref);
    } catch {
      /* ignore */
    }
    set({ pref, still: isStill(pref) });
    mark();
  },
}));

/** for the canvas loops: read every frame (`matches`, like the media query it replaces) */
export const stillMotion = {
  get matches() {
    return useMotion.getState().still;
  },
};

/** for the CSS animations (index.css) */
function mark() {
  document.documentElement.toggleAttribute("data-still", useMotion.getState().still);
}
mark();
mq?.addEventListener("change", () => {
  useMotion.setState((s) => ({ still: isStill(s.pref) }));
  mark();
});

let told = false;
/** called where a still picture looks broken («Поток», the visualizer): once per launch */
export function explainStill() {
  const s = useMotion.getState();
  if (told || s.pref !== "system" || !s.still) return;
  told = true;
  useToast.getState().show(
    { text: "Анимации выключены в настройках системы", action: { label: "Включить в Hearth", run: () => useMotion.getState().setPref("on") } },
    15_000,
  );
}
