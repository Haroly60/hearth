// «Поток» (SPEC §10) on the client: session settings, reactions, endless refill.
// The server is stateless: every portion request carries what was played and how it went.
import { create } from "zustand";

import { usePlayer, sessionListeners } from "../player/store";
import { api, type Track } from "./api";

const KEY = "hearth.flow";
const EARLY_MS = 30_000;

interface Flow {
  novelty: number; // 0 familiar … 1 new
  onlyLiked: boolean;
  played: string[];
  feedback: { track_id: string; event: string }[];
  loading: boolean;
  setNovelty(v: number): void;
  setOnlyLiked(v: boolean): void;
  start(): Promise<void>;
}

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Flow>;
  } catch {
    return {};
  }
})();

const CTX = { source: "wave" as const, id: null, name: "Поток" };

export const useFlow = create<Flow>((set, get) => {
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ novelty: get().novelty, onlyLiked: get().onlyLiked }));
    } catch {
      /* ignore */
    }
  };
  return {
    novelty: saved.novelty ?? 0.3,
    onlyLiked: saved.onlyLiked ?? false,
    played: [],
    feedback: [],
    loading: false,
    setNovelty(v) {
      set({ novelty: v });
      save();
    },
    setOnlyLiked(v) {
      set({ onlyLiked: v });
      save();
    },
    async start() {
      set({ played: [], feedback: [], loading: true });
      try {
        const batch = await fetchBatch([]);
        if (batch.length) usePlayer.getState().playContext(batch, 0, CTX);
      } finally {
        set({ loading: false });
      }
    },
  };
});

async function fetchBatch(queued: string[]): Promise<Track[]> {
  const f = useFlow.getState();
  return api.flowNext({
    novelty: f.novelty,
    only_liked: f.onlyLiked,
    exclude: [...new Set([...f.played, ...queued])],
    feedback: f.feedback.slice(-40),
  });
}

// how each «Поток» track ended → session reaction (+ buffer tracks join the library or leave)
sessionListeners.add((e) => {
  if (e.ctx?.source !== "wave") return;
  const early = e.reason === "skipped" && e.listenedMs < EARLY_MS;
  const finished = e.reason === "finished" || e.reason === "next_auto";
  const event = early ? "skip" : finished ? "finish" : null;
  useFlow.setState((s) => ({
    played: [...s.played, e.trackId].slice(-300),
    feedback: event ? [...s.feedback, { track_id: e.trackId, event }].slice(-100) : s.feedback,
  }));
  const t = usePlayer.getState().queue.find((q) => q.id === e.trackId);
  if (t?.preview && event) void api.flowReact(t.id, event).catch(() => {});
});

// endless: when ≤3 tracks are left, append the next portion
let refilling = false;
usePlayer.subscribe((s) => {
  if (s.context?.source !== "wave" || refilling) return;
  if (s.queue.length - 1 - s.index > 3) return;
  refilling = true;
  fetchBatch(s.queue.map((t) => t.id))
    .then((batch) => {
      const now = usePlayer.getState();
      if (now.context?.source === "wave" && batch.length) now.addToQueue(batch);
    })
    .catch(() => {})
    .finally(() => setTimeout(() => (refilling = false), 3000));
});

/** A like on a «new» track takes it into the library (and tells the session). */
export function onLike(t: Track, value: number) {
  if (value > 0 && t.preview) void api.flowReact(t.id, "like").catch(() => {});
  if (usePlayer.getState().context?.source === "wave")
    useFlow.setState((s) => ({ feedback: [...s.feedback, { track_id: t.id, event: value > 0 ? "like" : "dislike" }] }));
}

export async function playRadio(t: Track) {
  const list = await api.radio(t.id);
  if (list.length) usePlayer.getState().playContext(list, 0, { source: "radio", id: t.id, name: `Радио: ${t.title}` });
}
