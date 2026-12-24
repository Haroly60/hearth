// What plays when the queue is over (owner 2026-12-20: «добавление волны по исполнителю в очередь, как с альбомами»).
// Library tracks go into the queue itself; a wave has no end and a release that is not in the library has no files yet,
// so they stand after it, in their order. Only the list is here, lib/flow.ts turns it on.
import { shared } from "../brain";
import type { Track } from "./api";
import type { FlowSeed } from "./flow";
import type { Listenable } from "./listen";
import type { PlayContext } from "../player/store";

export type Next =
  | { kind: "wave"; seed: FlowSeed | null; /** plays first: «Волна по треку» */ first?: Track }
  /** a Deezer / SoundCloud release: its tracks are asked for when its turn comes */
  | { kind: "release"; id: number; sc: boolean; title: string; artist: string; cover: string | null; /** a library album that is only partly here, put whole */ whole?: boolean }
  /** one song from the search */
  | { kind: "song"; album: Listenable }
  /** the queue that went on before something was put right after the current track */
  | { kind: "list"; tracks: Track[]; ctx: PlayContext };

const KEY = "hearth.upnext";
/** a wave, or what is left of one: it goes on by itself, nothing can stand after it */
export const endless = (n: Next) => n.kind === "wave" || (n.kind === "list" && n.ctx.source === "wave");
const load = (): Next[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x?.kind === "wave" || (x?.kind === "release" && x.id) || (x?.kind === "song" && x.album) || (x?.kind === "list" && x.tracks?.length && x.ctx)) : [];
  } catch {
    return [];
  }
};

export const useUpNext = shared<{ items: Next[]; add(n: Next): void; /** before everything else */ addFirst(l: Next[]): void; /** library tracks: to the queue that waits here; false = none does */ append(l: Track[]): boolean; remove(n: Next): void; take(): Next | undefined; clear(): void }>("upnext", (set, get) => {
  const write = (items: Next[]) => {
    set({ items });
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
    } catch {
      /* ignore */
    }
  };
  return {
    items: load(),
    add(n) {
      // a wave never ends: it is always the last one, and there is one (also the rest of a wave that waits as a list)
      const rest = get().items.filter((x) => !endless(x));
      write(n.kind === "wave" ? [...rest, n] : [...rest, n, ...get().items.filter(endless)]);
    },
    addFirst(l) {
      write([...l, ...get().items]);
    },
    append(l) {
      const at = get().items.findLastIndex((x) => x.kind === "list");
      if (at < 0) return false;
      write(get().items.map((x, i) => (i === at && x.kind === "list" ? { ...x, tracks: [...x.tracks, ...l] } : x)));
      return true;
    },
    remove(n) {
      const k = JSON.stringify(n); // from the window it comes as a copy
      const at = get().items.findIndex((x) => x === n || JSON.stringify(x) === k);
      write(get().items.filter((_, i) => i !== at));
    },
    take() {
      const [first, ...rest] = get().items;
      if (first) write(rest);
      return first;
    },
    clear() {
      if (get().items.length) write([]);
    },
  };
});
