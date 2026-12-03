// «Поток» (SPEC §10) on the client: session settings, reactions, endless refill.
// The server is stateless: every portion request carries what was played and how it went.
import { create } from "zustand";

import { queueEndListeners, sessionListeners, usePlayer } from "../player/store";
import { api, type Track } from "./api";

const KEY = "hearth.flow";
const EARLY_MS = 30_000;

export type FlowSeed =
  | { kind: "artist"; name: string }
  | { kind: "album"; id: string; name: string }
  | { kind: "track"; id: string; name: string };

interface Flow {
  novelty: number; // 0 familiar … 1 new
  onlyLiked: boolean;
  /** carry on with a wave when a track / album ends without repeat */
  autoWave: boolean;
  seed: FlowSeed | null;
  played: string[];
  feedback: { track_id: string; event: string }[];
  loading: boolean;
  setNovelty(v: number): void;
  setOnlyLiked(v: boolean): void;
  setAutoWave(v: boolean): void;
  start(seed?: FlowSeed | null, exclude?: string[]): Promise<void>;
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
      localStorage.setItem(KEY, JSON.stringify({ novelty: get().novelty, onlyLiked: get().onlyLiked, autoWave: get().autoWave }));
    } catch {
      /* ignore */
    }
  };
  return {
    novelty: saved.novelty ?? 0.3,
    onlyLiked: saved.onlyLiked ?? false,
    autoWave: saved.autoWave ?? true,
    seed: null,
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
    setAutoWave(v) {
      set({ autoWave: v });
      save();
    },
    async start(seed = null, exclude = []) {
      set({ played: exclude, feedback: [], loading: true, seed });
      try {
        const batch = await fetchBatch([]);
        const id = seed ? `${seed.kind}:${seed.kind === "artist" ? seed.name : seed.id}` : null;
        const name = seed ? `Поток: ${seed.name}` : "Поток";
        if (batch.length) usePlayer.getState().playContext(batch, 0, { ...CTX, id, name });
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
    seed: f.seed,
  });
}

// how each «Поток» track ended → session reaction. A cached find never joins the library by itself
// (only ♥ / «В библиотеку»): heard → history, early skip → dropped from the cache.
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
  if (t?.preview) void api.flowReact(t.id, event ?? "played").catch(() => {});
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

/** A like tells the session (Core itself takes a liked «new» track into the library). */
export function onLike(t: Track, value: number) {
  if (usePlayer.getState().context?.source === "wave")
    useFlow.setState((s) => ({ feedback: [...s.feedback, { track_id: t.id, event: value > 0 ? "like" : "dislike" }] }));
}

export async function playRadio(t: Track) {
  const list = await api.radio(t.id);
  if (list.length) usePlayer.getState().playContext(list, 0, { source: "radio", id: t.id, name: `Радио: ${t.title}` });
}

// a track / album / playlist ended without repeat → the wave carries on from it
queueEndListeners.add((ctx, last) => {
  const f = useFlow.getState();
  if (!f.autoWave || !last || ctx?.source === "wave") return;
  const seed: FlowSeed =
    ctx?.source === "artist" && ctx.id
      ? { kind: "artist", name: ctx.id }
      : ctx?.source === "album" && ctx.id
        ? { kind: "album", id: ctx.id, name: ctx.name || last.album || "" }
        : { kind: "track", id: last.id, name: last.title };
  void f.start(seed, usePlayer.getState().queue.map((t) => t.id));
});

export const waveBy = (seed: FlowSeed) => useFlow.getState().start(seed);

/** «Поток» as one start/stop switch: the home card and the sphere use it. Any wave counts — also the one
 * started from a track / artist / album, e.g. automatically after the queue ran out.
 * Not running → start; playing → pause; paused (still a wave queue) → resume. */
export function useFlowSwitch() {
  const loading = useFlow((s) => s.loading);
  const active = usePlayer((s) => s.context?.source === "wave" && s.queue.length > 0);
  /** what the wave started from, e.g. «Поток: uwu»; null for the plain one */
  const seedName = usePlayer((s) => (s.context?.source === "wave" && s.context.id != null ? s.context.name : null));
  const playing = usePlayer((s) => s.playing) && active;
  const toggle = () => {
    if (loading) return;
    const p = usePlayer.getState();
    if (playing) p.pause();
    else if (active) p.play();
    else void useFlow.getState().start();
  };
  return { loading, active, playing, seedName, toggle };
}
