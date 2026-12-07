// «Наборы оформления» (owner 2026-12-07): the colours, the visualizer and the whole «Расположение» under one name, to
// switch between with a click. Per device, like the layout itself. Not in a set: animations, page memory, the window's
// panels (they are about the computer, not the look).
import { create } from "zustand";

import { type Item, knownWidgets, useLayout, type Zone } from "./layout";
import { useUI, type VizCover, type VizStyleName } from "./nav";
import { type ThemePref, useTheme } from "./theme";
import { useToast } from "./toast";

export interface Look {
  theme: { pref: ThemePref; manualAccent: string; coverAccent: boolean };
  viz: { style: VizStyleName; scale: number; cover?: VizCover; /** sets saved before «cover» */ disk?: boolean; coverBg: boolean };
  zones: Partial<Record<Zone, Item[]>>;
  known: Partial<Record<Zone, string[]>>;
}
export interface SavedLook {
  id: string;
  name: string;
  look: Look;
}

/** as Hearth is installed (no zones = the defaults of each) */
export const STANDARD: Look = {
  theme: { pref: "auto", manualAccent: "#c8a26b", coverAccent: false },
  viz: { style: "circle", scale: 0.5, cover: "disk", coverBg: true },
  zones: {},
  known: {},
};

export function currentLook(): Look {
  const t = useTheme.getState();
  const u = useUI.getState();
  return structuredClone({
    theme: { pref: t.pref, manualAccent: t.manualAccent, coverAccent: t.coverAccent },
    viz: { style: u.vizStyle, scale: u.vizScale, cover: u.vizCover, coverBg: u.coverBg },
    zones: useLayout.getState().zones,
    known: knownWidgets(),
  });
}

function put(l: Look) {
  const t = useTheme.getState();
  t.setPref(l.theme.pref);
  t.setManualAccent(l.theme.manualAccent);
  t.setCoverAccent(l.theme.coverAccent);
  const u = useUI.getState();
  u.setVizStyle(l.viz.style);
  u.setVizScale(l.viz.scale);
  u.setVizCover(l.viz.cover ?? (l.viz.disk === false ? "round" : "disk"));
  u.setCoverBg(l.viz.coverBg);
  useLayout.getState().replaceAll(structuredClone(l.zones), l.known);
}

/** what was set before is one click away: an unsaved look is not lost */
export function applyLook(name: string, l: Look) {
  const before = currentLook();
  put(l);
  useToast.getState().show({ text: `Оформление: «${name}»`, action: { label: "Вернуть", run: () => put(before) } }, 10_000);
}

const KEY = "hearth.looks.v1";
const load = (): SavedLook[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x?.id && x.name && x.look?.theme && x.look.viz && x.look.zones) : [];
  } catch {
    return [];
  }
};

export const useLooks = create<{
  looks: SavedLook[];
  /** the current look under this name; a set with the same name is replaced */
  save(name: string): void;
  remove(id: string): void;
}>((set, get) => {
  const write = (looks: SavedLook[]) => {
    set({ looks });
    try {
      localStorage.setItem(KEY, JSON.stringify(looks));
    } catch {
      /* ignore */
    }
  };
  return {
    looks: load(),
    save(raw) {
      const name = raw.trim().slice(0, 40);
      if (!name) return;
      const look = currentLook();
      const same = get().looks.find((l) => l.name.toLowerCase() === name.toLowerCase());
      write(same ? get().looks.map((l) => (l === same ? { ...l, look } : l)) : [...get().looks, { id: crypto.randomUUID(), name, look }]);
    },
    remove(id) {
      const was = get().looks;
      const gone = was.find((l) => l.id === id);
      if (!gone) return;
      write(was.filter((l) => l.id !== id));
      useToast.getState().show({ text: `Набор «${gone.name}» удалён`, action: { label: "Вернуть", run: () => write([...get().looks, gone]) } });
    },
  };
});
