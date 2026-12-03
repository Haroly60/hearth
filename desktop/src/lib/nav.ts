import { create } from "zustand";

export type Route =
  | { page: "home" }
  | { page: "search"; q?: string }
  | { page: "library"; tab?: "tracks" | "albums" | "artists" | "liked" | "playlists" }
  | { page: "album"; id: string }
  | { page: "artist"; name: string }
  | { page: "playlist"; id: string }
  | { page: "review" }
  | { page: "stats" }
  | { page: "flow" }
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
    collapseNowPlaying();
    if (JSON.stringify(r) === JSON.stringify(get().route)) return;
    set({ back: [...get().back.slice(-50), get().route], fwd: [], route: r });
  },
  goBack() {
    const b = get().back;
    if (!b.length) return;
    collapseNowPlaying();
    set({ route: b[b.length - 1], back: b.slice(0, -1), fwd: [get().route, ...get().fwd] });
  },
  goForward() {
    const f = get().fwd;
    if (!f.length) return;
    collapseNowPlaying();
    set({ route: f[0], fwd: f.slice(1), back: [...get().back, get().route] });
  },
}));

/** Any page change (album/artist link in the player bar, queue, lyrics…) folds the fullscreen
 *  visualizer / lyrics away — otherwise the new page opens hidden under it. */
function collapseNowPlaying() {
  if (useUI.getState().nowPlaying) useUI.getState().setNowPlaying(false);
}

export type VizStyleName = "bars" | "mirror" | "circle" | "dots";
/** styles offered in the switcher; a saved one that is gone («Зеркало», removed 2026-12-03) → the default */
export const VIZ_STYLES: VizStyleName[] = ["bars", "circle", "dots"];
const VIZ_DEFAULT: VizStyleName = "bars";

interface UI {
  queueOpen: boolean;
  queueWidth: number;
  nowPlaying: boolean;
  npMode: "viz" | "lyrics";
  vizStyle: VizStyleName;
  /** visualizer height multiplier, 0.2..1 */
  vizScale: number;
  /** «Круг» / «Точки»: the cover as a turning record (on) or a plain round cover (off) */
  vizDisk: boolean;
  setVizDisk(v: boolean): void;
  /** «Фон из обложки»: the blurred, drifting cover behind any visualizer (off = plain dark) */
  coverBg: boolean;
  setCoverBg(v: boolean): void;
  /** artist page: tracks then album covers, or the other way round */
  artistOrder: "tracks" | "albums";
  setArtistOrder(o: "tracks" | "albums"): void;
  editing: string | null; // track id in tag editor
  setQueueOpen(v: boolean): void;
  setQueueWidth(w: number): void;
  setNowPlaying(v: boolean): void;
  setNpMode(m: "viz" | "lyrics"): void;
  setVizStyle(s: VizStyleName): void;
  setVizScale(v: number): void;
  /** V: open now-playing, or switch between its two modes when already open */
  cycleNowPlaying(): void;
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
      const { queueOpen, queueWidth, npMode, vizStyle, vizScale, vizDisk, artistOrder, coverBg } = get();
      localStorage.setItem(UI_KEY, JSON.stringify({ queueOpen, queueWidth, npMode, vizStyle, vizScale, vizDisk, artistOrder, coverBg }));
    } catch {
      /* ignore */
    }
  };
  return {
    queueOpen: savedUi.queueOpen ?? true,
    queueWidth: savedUi.queueWidth ?? 300,
    nowPlaying: false,
    npMode: savedUi.npMode ?? "viz",
    vizStyle: savedUi.vizStyle && VIZ_STYLES.includes(savedUi.vizStyle) ? savedUi.vizStyle : VIZ_DEFAULT,
    vizScale: savedUi.vizScale ?? 0.5,
    vizDisk: savedUi.vizDisk ?? true,
    setVizDisk(v) {
      set({ vizDisk: v });
      save();
    },
    artistOrder: savedUi.artistOrder ?? "tracks",
    coverBg: savedUi.coverBg ?? true,
    setCoverBg(v) {
      set({ coverBg: v });
      save();
    },
    setArtistOrder(o) {
      set({ artistOrder: o });
      save();
    },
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
    setNpMode(m) {
      set({ npMode: m, nowPlaying: true });
      save();
    },
    setVizStyle(s) {
      set({ vizStyle: s });
      save();
    },
    setVizScale(v) {
      set({ vizScale: Math.max(0.2, Math.min(1, v)) });
      save();
    },
    cycleNowPlaying() {
      if (!get().nowPlaying) set({ nowPlaying: true });
      else set({ npMode: get().npMode === "viz" ? "lyrics" : "viz" });
      save();
    },
    setEditing(id) {
      set({ editing: id });
    },
  };
});
