import { create } from "zustand";

export type Route =
  | { page: "home" }
  | { page: "search"; q?: string }
  | { page: "library"; tab?: "tracks" | "albums" | "artists" | "liked" }
  | { page: "album"; id: string }
  | { page: "artist"; name: string }
  | { page: "playlist"; id: string }
  | { page: "review" }
  | { page: "settings" };

interface Nav {
  route: Route;
  back: Route[];
  fwd: Route[];
  go(r: Route): void;
  goBack(): void;
  goForward(): void;
}

export const useNav = create<Nav>((set, get) => ({
  route: { page: "home" },
  back: [],
  fwd: [],
  go(r) {
    if (JSON.stringify(r) === JSON.stringify(get().route)) return;
    set({ back: [...get().back.slice(-50), get().route], fwd: [], route: r });
  },
  goBack() {
    const b = get().back;
    if (!b.length) return;
    set({ route: b[b.length - 1], back: b.slice(0, -1), fwd: [get().route, ...get().fwd] });
  },
  goForward() {
    const f = get().fwd;
    if (!f.length) return;
    set({ route: f[0], fwd: f.slice(1), back: [...get().back, get().route] });
  },
}));

interface UI {
  queueOpen: boolean;
  queueWidth: number;
  nowPlaying: boolean;
  editing: string | null; // track id in tag editor
  setQueueOpen(v: boolean): void;
  setQueueWidth(w: number): void;
  setNowPlaying(v: boolean): void;
  setEditing(id: string | null): void;
}

const UI_KEY = "hearth.ui.v1";
const savedUi = (() => {
  try {
    return JSON.parse(localStorage.getItem(UI_KEY) ?? "{}") as Partial<UI>;
  } catch {
    return {};
  }
})();

export const useUI = create<UI>((set, get) => {
  const save = () => {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({ queueOpen: get().queueOpen, queueWidth: get().queueWidth }));
    } catch {
      /* ignore */
    }
  };
  return {
    queueOpen: savedUi.queueOpen ?? true,
    queueWidth: savedUi.queueWidth ?? 300,
    nowPlaying: false,
    editing: null,
    setQueueOpen(v) {
      set({ queueOpen: v });
      save();
    },
    setQueueWidth(w) {
      set({ queueWidth: Math.max(220, Math.min(520, w)) });
      save();
    },
    setNowPlaying(v) {
      set({ nowPlaying: v });
    },
    setEditing(id) {
      set({ editing: id });
    },
  };
});
