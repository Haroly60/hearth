// «Поток» (SPEC §10) on the client: session settings, reactions, endless refill.
// The server is stateless: every portion request carries what was played and how it went.
import { create } from "zustand";

import { queueEndListeners, type SessionEnd, sessionListeners, usePlayer } from "../player/store";
import { api, type Track } from "./api";
import { listening, useListen } from "./listen";
import { useToast } from "./toast";

const KEY = "hearth.flow";
const EARLY_MS = 30_000;

export type FlowSeed =
  | { kind: "artist"; name: string; only?: boolean }
  | { kind: "album"; id: string; name: string }
  | { kind: "track"; id: string; name: string }
  /** «Волна по новинкам»: the tracks of «Новые релизы» */
  | { kind: "new"; name: string }
  /** how energetic the tracks sound (Core: recs/mood.py) */
  | { kind: "mood"; mood: "calm" | "energetic"; name: string };

/** the play context's id of a wave */
const seedId = (s: FlowSeed | null): string | null => {
  if (!s) return null;
  if (s.kind === "new") return "new";
  if (s.kind === "mood") return `mood:${s.mood}`;
  return s.kind === "artist" ? `artist:${s.name}${s.only ? ":only" : ""}` : `${s.kind}:${s.id}`;
};

interface StartHow {
  /** plays first, the wave goes on from it */
  first?: Track;
  /** the current track plays on, the wave comes after it */
  after?: boolean;
  /** started by itself (the queue ended): no «Вернуть» note */
  auto?: boolean;
}

interface Flow {
  novelty: number; // 0 familiar … 1 new
  /** carry on with a wave when a track / album ends without repeat */
  autoWave: boolean;
  seed: FlowSeed | null;
  played: string[];
  feedback: { track_id: string; event: string }[];
  loading: boolean;
  /** the queue is over, its next portion is still being picked */
  waitingNext: boolean;
  /** when the waiting (either of the two) began */
  since: number;
  setNovelty(v: number): void;
  setAutoWave(v: boolean): void;
  start(seed?: FlowSeed | null, exclude?: string[], how?: StartHow): Promise<void>;
}

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Flow>;
  } catch {
    return {};
  }
})();

const CTX = { source: "wave" as const, id: null, name: "Поток" };

/** The player keeps its queue over a restart, the wave's label included («Поток: спокойное»). Without its seed the
 * refill was a plain «Поток» from the whole library (owner 2026-12-10: loud tracks in «Спокойное»). The seed comes
 * back only if the restored queue is that very wave. */
function restoredSeed(): FlowSeed | null {
  const ctx = usePlayer.getState().context;
  const s = saved.seed ?? null;
  return s && ctx?.source === "wave" && ctx.id === seedId(s) ? s : null;
}

function save() {
  const f = useFlow.getState();
  try {
    localStorage.setItem(KEY, JSON.stringify({ novelty: f.novelty, autoWave: f.autoWave, seed: f.seed }));
  } catch {
    /* ignore */
  }
}

export const useFlow = create<Flow>((set, get) => {
  return {
    novelty: saved.novelty ?? 0.3,
    autoWave: saved.autoWave ?? true,
    seed: restoredSeed(),
    played: [],
    feedback: [],
    loading: false,
    waitingNext: false,
    since: 0,
    setNovelty(v) {
      set({ novelty: v });
      save();
      // the portion already queued was picked with the old mix (owner 2026-12-05: «100 % знакомое», new tracks
      // still played): once the slider rests, the upcoming wave tracks are picked again
      mix++;
      if (retune) clearTimeout(retune);
      retune = setTimeout(() => void remix(), 400);
    },
    setAutoWave(v) {
      set({ autoWave: v });
      save();
    },
    async start(seed = null, exclude = [], how = {}) {
      const g = ++starts;
      // what was asked for last plays: a track still loading («Новинки») must not cut into the wave when it is ready
      if (!how.auto && useListen.getState().handed === 0) useListen.getState().stop();
      const asked = useListen.getState().askedAt;
      const m = mix;
      const was = { ctx: usePlayer.getState().context, cur: usePlayer.getState().current() };
      const old = { played: get().played, feedback: get().feedback, seed: get().seed };
      const lead = how.after ? was.cur : (how.first ?? null);
      set({ played: exclude, feedback: [], loading: true, since: Date.now(), seed });
      try {
        const batch = await fetchBatch(lead ? [...exclude, lead.id] : exclude);
        if (g !== starts) return;
        if (usePlayer.getState().context !== was.ctx || useListen.getState().askedAt !== asked || (how.after && usePlayer.getState().current()?.id !== was.cur?.id)) {
          set(old); // something else was turned on meanwhile
          return;
        }
        if (how.first) batch.unshift(how.first);
        const id = seedId(seed);
        const name = !seed ? "Поток" : seed.kind === "new" ? "Волна по новинкам" : seed.kind === "artist" && seed.only ? `Только ${seed.name}` : `Поток: ${seed.name}`;
        const p = usePlayer.getState();
        const undo = { label: "Вернуть", run: goBack };
        if (!batch.length) {
          set(old);
          if (!how.auto)
            useToast.getState().show({ text: seed?.kind === "new" ? "Новинки ещё скачиваются, попробуй через минуту" : "Пока не из чего собрать волну" });
        } else if (how.after && was.cur) {
          beforeWave = old;
          p.continueWith(batch, { ...CTX, id, name });
          if (m !== mix) void remix();
          useToast.getState().show({ text: `После «${short(was.cur.title)}» заиграет волна по нему`, action: { label: "Отменить", run: goBack } }, 10_000);
        } else {
          beforeWave = old;
          p.playContext(batch, 0, { ...CTX, id, name });
          if (m !== mix) void remix(); // the slider was moved while the wave was being picked
          if (was.cur && !how.auto) useToast.getState().show({ text: `${name}. До этого: «${short(was.cur.title)}»`, action: undo }, 10_000);
        }
      } catch (e) {
        if (g !== starts) return;
        set(old);
        console.warn("the wave did not start", e);
        failed(e, () => void get().start(seed, exclude, how));
      } finally {
        if (g === starts) set({ loading: false });
      }
    },
  };
});

let starts = 0;
useFlow.subscribe((s, p) => {
  if (s.seed !== p.seed) save();
});
/** someone waited for a wave: what went wrong and what to press (CLAUDE.md, «Обратная связь») */
function failed(e: unknown, retry: () => void) {
  const why = e instanceof TypeError || (e as Error)?.name === "TimeoutError" ? "Hearth не отвечает" : "внутренняя ошибка";
  useToast.getState().show({ text: `Не получилось собрать волну: ${why}`, action: { label: "Повторить", run: retry } }, 20_000);
}
const short = (t: string) => (t.length > 32 ? `${t.slice(0, 31)}…` : t);
/** the session of the wave that was replaced by another one */
let beforeWave: Pick<Flow, "played" | "feedback" | "seed"> | null = null;
function goBack() {
  usePlayer.getState().back();
}
// «Вернуть», ⏮ at the start of the wave: the wave that played before goes on with its own seed and reactions
usePlayer.subscribe((s, prev) => {
  if (s.context === prev.context || !prev.before || s.before || s.context !== prev.before.context) return;
  if (s.context?.source === "wave" && beforeWave) useFlow.setState(beforeWave);
  beforeWave = null;
});

/** The wave button of the player bar (owner 2026-12-07: pressed by accident, the track was lost). It never cuts the
 * music: the track plays on, the wave follows it; a second press takes it back. */
export function waveAfterCurrent() {
  const p = usePlayer.getState();
  const t = p.current();
  if (!t) return;
  const b = p.before;
  if (p.context?.id === `track:${t.id}` && b?.queue[b.index]?.id === t.id) {
    p.back();
    useToast.getState().show({ text: "Волна отменена, очередь прежняя" }, 4000);
    return;
  }
  void useFlow.getState().start({ kind: "track", id: t.id, name: t.title }, [], { after: true });
}

/** «Случайный трек»: any track of the library. «Давно не слушал»: a liked / replayed one not heard for the longest. */
export function pickStart(kind: "random" | "forgotten", tracks: Track[], stats: { id: string; plays: number; last: number }[], rnd = Math.random): Track | null {
  let pool = tracks.filter((t) => !t.preview && t.liked >= 0);
  if (kind === "forgotten") {
    const st = new Map(stats.map((x) => [x.id, x]));
    const loved = pool.filter((t) => t.liked > 0 || (st.get(t.id)?.plays ?? 0) >= 2);
    const last = (t: Track) => st.get(t.id)?.last ?? 0;
    if (loved.length) pool = loved.sort((a, b) => last(a) - last(b)).slice(0, Math.max(10, Math.ceil(loved.length / 5)));
  }
  return pool[Math.floor(rnd() * pool.length)] ?? null;
}

let retune: ReturnType<typeof setTimeout> | null = null;
/** grows with the slider: a portion asked for before it moved is thrown away */
let mix = 0;
let remixing = 0;
/** tracks brought by the wave: the rest of the queue was put there by hand and stays */
const brought = new Set<string>();

/** The slider moved while the wave plays: what is ahead is picked anew, the current track plays on. The old queue
 * stays until the new one is here. */
async function remix(): Promise<void> {
  const { context, queue, index } = usePlayer.getState();
  if (context?.source !== "wave") return;
  const m = ++mix;
  const mine = (t: Track) => !brought.has(t.id);
  remixing++;
  try {
    const batch = await fetchBatch([...queue.slice(0, index + 1), ...queue.slice(index + 1).filter(mine)].map((t) => t.id));
    const now = usePlayer.getState();
    if (m !== mix || now.context !== context || !batch.length) return;
    const have = new Set([...now.queue.slice(0, now.index + 1), ...now.queue.slice(now.index + 1).filter(mine)].map((t) => t.id));
    now.replaceUpcoming(mine, batch.filter((t) => !have.has(t.id)));
  } catch (e) {
    if (m === mix && usePlayer.getState().context === context) failed(e, () => void remix());
  } finally {
    remixing--;
  }
}

const PORTION = 5; // short portions: a reaction shows in the wave within a couple of tracks

/** `order`: the queue as it will play before this portion (its tail: the caps and the first transition). */
async function fetchBatch(order: string[]): Promise<Track[]> {
  const f = useFlow.getState();
  const batch = await api.flowNext({
    novelty: f.novelty,
    exclude: [...new Set([...f.played, ...order])],
    recent: order.slice(-10),
    feedback: f.feedback.slice(-40),
    seed: f.seed,
    n: PORTION,
    skip_skits: usePlayer.getState().settings?.skipSkits ?? false,
  });
  for (const t of batch) brought.add(t.id);
  return batch;
}

type FlowEvent = "finish" | "replay" | "skip" | "played" | "scrub";

/** How a «Поток» track ended, as the wave reads it (Core: engine.FLOW_EVENTS). */
function flowEvent(e: SessionEnd, heardBefore: boolean): FlowEvent | null {
  if (e.reason === "stopped") return null; // closed / switched away: says nothing about the track
  if (e.reason === "skipped") return e.listenedMs < EARLY_MS ? "skip" : "played";
  // played to the end: replay (again in this session, or restarted) > finish; scrubbed through = a mild no
  if (heardBefore || e.listenedMs > e.durationMs * 1.4) return "replay";
  if (e.durationMs > 0 && e.listenedMs < e.durationMs * 0.5) return "scrub";
  return "finish";
}

// how each «Поток» track ended → session reaction. A cached find never joins the library by itself
// (only ♥ / «В библиотеку»): heard → history, early skip → dropped from the cache.
sessionListeners.add((e) => {
  if (e.ctx?.source !== "wave") return;
  const event = flowEvent(e, useFlow.getState().played.includes(e.trackId));
  useFlow.setState((s) => ({
    played: [...s.played, e.trackId].slice(-300),
    feedback: event ? [...s.feedback, { track_id: e.trackId, event }].slice(-100) : s.feedback,
  }));
  const t = usePlayer.getState().queue.find((q) => q.id === e.trackId);
  const react = event === "skip" ? "skip" : event === "finish" || event === "replay" ? "finish" : "played";
  if (t?.preview) void api.flowReact(t.id, react).catch(() => {});
});

// endless: when ≤2 tracks are left, append the next portion. A failure here is silent and tried again: nobody waits
// for it until the queue is over (goOn)
let refill: Promise<void> | null = null;
let refillAt = 0;
function more(): Promise<void> {
  const { context, queue } = usePlayer.getState();
  const m = mix;
  refill ??= fetchBatch(queue.map((t) => t.id))
    .then((batch) => {
      const now = usePlayer.getState();
      if (m === mix && now.context === context && batch.length) now.addToQueue(batch);
    })
    .finally(() => {
      refill = null;
      refillAt = Date.now() + 3000;
    });
  return refill;
}
usePlayer.subscribe((s) => {
  if (s.context?.source !== "wave" || refill || remixing || Date.now() < refillAt) return;
  if (s.queue.length - 1 - s.index > 2) return;
  more().catch((e) => console.warn("wave refill", e));
});

/** The wave's queue is over (or ⏭ on its last track) before the next portion came: wait for it and play on. */
async function goOn() {
  if (useFlow.getState().waitingNext) return;
  const { context, index, queue } = usePlayer.getState();
  const id = queue[index]?.id;
  const same = () => {
    const p = usePlayer.getState();
    return p.context === context && p.current()?.id === id;
  };
  const left = () => {
    const p = usePlayer.getState();
    return p.queue.length - 1 - p.index;
  };
  useFlow.setState({ waitingNext: true, since: Date.now() });
  try {
    if (refill) await refill.catch(() => {}); // the silent one; it may belong to the wave before this one
    for (let m = -1; same() && left() <= 0 && m !== mix; ) {
      m = mix; // the slider moved meanwhile: that portion was thrown away, ask again
      await more();
    }
    if (!same()) return;
    if (left() > 0) usePlayer.getState().next();
    else useToast.getState().show({ text: "Волна закончилась: подходящих треков больше нет", action: { label: "Поискать ещё", run: () => void goOn() } }, 20_000);
  } catch (e) {
    console.warn("the wave did not go on", e);
    if (same()) failed(e, () => void goOn());
  } finally {
    useFlow.setState({ waitingNext: false });
  }
}

/** A like tells the session (Core itself takes a liked «new» track into the library). */
export function onLike(t: Track, value: number) {
  if (usePlayer.getState().context?.source === "wave")
    useFlow.setState((s) => ({ feedback: [...s.feedback, { track_id: t.id, event: value > 0 ? "like" : "dislike" }] }));
}

// a track / album / playlist ended without repeat → the wave carries on from it
queueEndListeners.add((ctx, last) => {
  const f = useFlow.getState();
  if (ctx?.source === "wave" && last && !f.loading) void goOn();
  if (!f.autoWave || f.loading || !last || ctx?.source === "wave") return;
  if (ctx?.source === "listen" && listening()) return; // the album's next track is still loading
  const seed: FlowSeed =
    ctx?.source === "artist" && ctx.id
      ? { kind: "artist", name: ctx.id }
      : ctx?.source === "album" && ctx.id
        ? { kind: "album", id: ctx.id, name: ctx.name || last.album || "" }
        : { kind: "track", id: last.id, name: last.title };
  void f.start(seed, usePlayer.getState().queue.map((t) => t.id), { auto: true });
});

export const waveBy = (seed: FlowSeed) => useFlow.getState().start(seed);

/** «Волна по треку» in the menu: the track itself plays first; if it is the one playing, it plays on. */
export function waveFrom(t: Track) {
  const same = usePlayer.getState().current()?.id === t.id;
  return useFlow.getState().start({ kind: "track", id: t.id, name: t.title }, [], same ? { after: true } : { first: t });
}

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
    else if (active) {
      useListen.getState().stop(); // a track that was still loading would cut in when ready
      p.play();
    } else void useFlow.getState().start();
  };
  return { loading, active, playing, seedName, toggle };
}
