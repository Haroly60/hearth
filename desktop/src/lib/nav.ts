import type { CreditsMode } from "./credits";
import { create } from "zustand";

export type Route =
  | { page: "home" }
  /** view «adds»: what was asked to be added, instead of results */
  | { page: "search"; q?: string; view?: "adds" }
  | { page: "library"; tab?: "tracks" | "albums" | "artists" | "liked" | "playlists" | "trash" }
  | { page: "album"; id: string }
  | { page: "dzalbum"; id: number; title?: string; sc?: boolean }
  /** what a friend sent by «Поделиться» */
  | { page: "shared"; id: number }
  | { page: "artist"; name: string }
  | { page: "ytchannel"; id: string; name?: string }
  | { page: "playlist"; id: string }
  | { page: "review" }
  | { page: "stats" }
  | { page: "flow" }
  | { page: "friends" }
  | { page: "settings" };

interface Nav {
  route: Route;
  back: Route[];
  fwd: Route[];
  /** how this page was come to: a page returned to may show itself as it was left */
  returned: boolean;
  /** times the open page was asked for once more («Главная» on «Главная»: what is open over it closes) */
  again: number;
  go(r: Route): void;
  /** this page is really another one (a not-downloaded album → its Deezer page): no extra «back» step */
  replace(r: Route): void;
  goBack(): void;
  goForward(): void;
}

export const useNav = create<Nav>((set, get) => ({
  route: { page: "home" },
  back: [],
  fwd: [],
  returned: false,
  again: 0,
  go(r) {
    collapseNowPlaying();
    if (JSON.stringify(r) === JSON.stringify(get().route)) return set({ again: get().again + 1 });
    set({ back: [...get().back.slice(-50), get().route], fwd: [], route: r, returned: false });
  },
  replace(r) {
    set({ route: r });
  },
  goBack() {
    const b = get().back;
    if (!b.length) return;
    collapseNowPlaying();
    set({ route: b[b.length - 1], back: b.slice(0, -1), fwd: [get().route, ...get().fwd], returned: true });
  },
  goForward() {
    const f = get().fwd;
    if (!f.length) return;
    collapseNowPlaying();
    set({ route: f[0], fwd: f.slice(1), back: [...get().back, get().route], returned: true });
  },
}));

/** Any page change (album/artist link in the player bar, queue, lyrics…) folds the fullscreen
 *  visualizer / lyrics away — otherwise the new page opens hidden under it. */
function collapseNowPlaying() {
  if (useUI.getState().nowPlaying) useUI.getState().setNowPlaying(false);
}

/** what is in the middle of the visualizer */
export type VizCover = "disk" | "round" | "square";
export type VizStyleName = "circle" | "dots" | "fog";
/** styles offered in the switcher; a saved one that is gone («Зеркало», «Полосы», removed 2026-12-03) → the default */
export const VIZ_STYLES: string[] = ["circle", "dots", "fog"];
const VIZ_DEFAULT: VizStyleName = "circle";

interface UI {
  queueOpen: boolean;
  queueWidth: number;
  nowPlaying: boolean;
  npMode: "viz" | "lyrics";
  vizStyle: VizStyleName;
  /** visualizer height multiplier, 0.2..1 */
  vizScale: number;
  /** the cover as a turning record, a plain round or a square one */
  vizCover: VizCover;
  setVizCover(v: VizCover): void;
  /** «Фон из обложки»: the blurred, drifting cover behind any visualizer (off = plain dark) */
  coverBg: boolean;
  setCoverBg(v: boolean): void;
  /** karaoke scrolled with the wheel: back to the current line after a few seconds (off = stays until the button) */
  lyricsSnap: boolean;
  setLyricsSnap(v: boolean): void;
  /** main sidebar folded to icons by the user (click on its empty space); null = automatic (narrow window) */
  sidebarCompact: boolean | null;
  setSidebarCompact(v: boolean): void;
  /** «Память страниц»: scroll position per page and the search query, kept pageMemorySec after leaving */
  pageMemory: boolean;
  setPageMemory(v: boolean): void;
  pageMemorySec: number;
  setPageMemorySec(v: number): void;
  /** artist page: tracks then album covers, or the other way round */
  artistOrder: "tracks" | "albums";
  setArtistOrder(o: "tracks" | "albums"): void;
  /** «Простые страницы» (owner 2026-12-20): the rare buttons of a page are only in its «⋯», the settings show the main ones */
  plain: boolean;
  /** «feat.» / «prod.» in titles (lib/credits.ts): as stored, feats to the artists + producers dim, or + producers hidden */
  credits: CreditsMode;
  setCredits(v: CreditsMode): void;
  setPlain(v: boolean): void;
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
/** «Память страниц» slider: 30 s … 15 min, step 30 s */
export const PAGE_MEMORY_MAX = 900;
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
      const { queueOpen, queueWidth, npMode, vizStyle, vizScale, vizCover, artistOrder, coverBg, sidebarCompact, lyricsSnap } = get();
      const { pageMemory, pageMemorySec, plain, credits } = get();
      localStorage.setItem(
        UI_KEY,
        JSON.stringify({ queueOpen, queueWidth, npMode, vizStyle, vizScale, vizCover, artistOrder, coverBg, sidebarCompact, lyricsSnap,
          pageMemory, pageMemorySec, plain, credits }),
      );
    } catch {
      /* ignore */
    }
  };
  return {
    queueOpen: savedUi.queueOpen ?? true,
    queueWidth: savedUi.queueWidth ?? 300,
    nowPlaying: false,
    npMode: savedUi.npMode ?? "viz",
    vizStyle: VIZ_STYLES.includes(savedUi.vizStyle ?? "") ? savedUi.vizStyle! : VIZ_DEFAULT,
    vizScale: savedUi.vizScale ?? 0.5,
    // vizDisk: the on/off switch before 2026-12-07
    vizCover: savedUi.vizCover ?? ((savedUi as { vizDisk?: boolean }).vizDisk === false ? "round" : "disk"),
    setVizCover(v) {
      set({ vizCover: v });
      save();
    },
    sidebarCompact: savedUi.sidebarCompact ?? null,
    setSidebarCompact(v) {
      set({ sidebarCompact: v });
      save();
    },
    artistOrder: savedUi.artistOrder ?? "tracks",
    coverBg: savedUi.coverBg ?? true,
    setCoverBg(v) {
      set({ coverBg: v });
      save();
    },
    lyricsSnap: savedUi.lyricsSnap ?? true,
    setLyricsSnap(v) {
      set({ lyricsSnap: v });
      save();
    },
    pageMemory: savedUi.pageMemory ?? true,
    setPageMemory(v) {
      set({ pageMemory: v });
      save();
    },
    pageMemorySec: savedUi.pageMemorySec ?? 120,
    setPageMemorySec(v) {
      set({ pageMemorySec: Math.max(30, Math.min(PAGE_MEMORY_MAX, Math.round(v / 30) * 30)) });
      save();
    },
    setArtistOrder(o) {
      set({ artistOrder: o });
      save();
    },
    credits: savedUi.credits ?? "dim",
    setCredits(v) {
      set({ credits: v });
      save();
    },
    plain: savedUi.plain ?? false,
    setPlain(v) {
      set({ plain: v });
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
