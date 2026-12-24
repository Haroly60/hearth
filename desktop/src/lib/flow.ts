// «Поток» (SPEC §10) on the client: session settings, reactions, endless refill.
// The server is stateless: every portion request carries what was played and how it went.

import { type PlayContext, queueEndListeners, type SessionEnd, sessionListeners, usePlayer } from "../player/store";
import { action, brain, shared } from "../brain";
import { api, type Track } from "./api";
import { ctxId, type Listenable, listening, useListen } from "./listen";
import { useToast } from "./toast";
import { endless, type Next, useUpNext } from "./upnext";

const KEY = "hearth.flow";
const EARLY_MS = 30_000;

export type FlowSeed =
  | { kind: "artist"; name: string; only?: boolean }
  | { kind: "album"; id: string; name: string }
  | { kind: "track"; id: string; name: string }
  /** «Поток новинок»: the tracks of «Новые релизы» */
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

/** a wave as it is called in the queue, the player and the notes */
export const seedTitle = (s: FlowSeed | null): string =>
  !s ? "Поток" : s.kind === "new" ? "Поток новинок" : s.kind === "artist" && s.only ? `Только ${s.name}` : `Поток: ${s.name}`;

interface StartHow {
  /** plays first, the wave goes on from it */
  first?: Track;
  /** the current track plays on, the wave comes after it */
  after?: boolean;
  /** started by itself (the queue ended): no «Вернуть» note */
  auto?: boolean;
  /** its turn came in the queue (lib/upnext.ts): said when it was put there */
  queued?: boolean;
  /** with `after`: the current track is over already, the wave plays at once */
  over?: boolean;
}

interface Flow {
  novelty: number; // 0 familiar … 1 new, as the user has set it
  /** where the app has moved the slider for this wave (the library has little like that artist); null: it stands where the user left it.
   * In sight and never against them: moved by hand it stays (`held`), the next wave starts from the user's own again */
  moved: number | null;
  movedAt: number;
  /** the wave's artist has no songs of their own to be found: it is by those they sang with; told once, `insteadAt` */
  instead: string[];
  insteadAt: number;
  /** the slider was moved by hand in this wave */
  held: boolean;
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
    localStorage.setItem(KEY, JSON.stringify({ novelty: f.novelty, moved: f.moved, held: f.held, autoWave: f.autoWave, seed: f.seed }));
  } catch {
    /* ignore */
  }
}

export const useFlow = shared<Flow>("flow", (set, get) => {
  return {
    novelty: saved.novelty ?? 0.3,
    moved: restoredSeed() ? (saved.moved ?? null) : null,
    movedAt: 0,
    instead: [],
    insteadAt: 0,
    held: !!restoredSeed() && !!saved.held,
    autoWave: saved.autoWave ?? true,
    seed: restoredSeed(),
    played: [],
    feedback: [],
    loading: false,
    waitingNext: false,
    since: 0,
    setNovelty(v) {
      set({ novelty: v, moved: null, held: !!get().seed && usePlayer.getState().context?.source === "wave" });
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
      ranOut = !!how.over;
      // what was asked for last plays: a track still loading («Новинки») must not cut into the wave when it is ready
      if (!how.auto && useListen.getState().handed === 0) useListen.getState().stop();
      const asked = useListen.getState().askedAt;
      const m = mix;
      const was = { ctx: usePlayer.getState().context, cur: usePlayer.getState().current() };
      const old = { played: get().played, feedback: get().feedback, seed: get().seed, moved: get().moved, held: get().held };
      const lead = how.after ? was.cur : (how.first ?? null);
      set({ played: exclude, feedback: [], loading: true, since: Date.now(), seed, moved: null, held: false });
      try {
        const ids = [...new Set([...exclude, ...(lead ? [lead.id] : []), ...(how.first ? [how.first.id] : [])])];
        let sought = false; // a minute passed: the wave follows the track that plays by now
        const gone = () =>
          usePlayer.getState().context !== was.ctx || useListen.getState().askedAt !== asked || (!!how.after && !sought && usePlayer.getState().current()?.id !== was.cur?.id);
        let batch = await fetchBatch(ids);
        // an artist who is not in the library: Core is getting their tracks, the wave starts with the first one
        if (!batch.length && seed?.kind === "artist" && !how.auto && g === starts && !gone()) {
          sought = true;
          const got = await firstTracks(seed.name, ids, () => g !== starts || gone());
          if (!got && g === starts) {
            set(old); // «Отменить»
            resume();
            return;
          }
          batch = got ?? [];
        }
        if (g !== starts) return;
        if (gone()) {
          set(old); // something else was turned on meanwhile
          return;
        }
        if (how.first && how.first.id !== (how.after ? was.cur?.id : undefined)) batch.unshift(how.first);
        const id = seedId(seed);
        const name = seedTitle(seed);
        const p = usePlayer.getState();
        const cur = p.current();
        const undo = { label: "Вернуть", run: goBack };
        if (!batch.length) {
          set(old);
          if (!how.auto)
            useToast.getState().show({ text: seed?.kind === "new" ? "Новинки ещё скачиваются, попробуй через минуту" : seed?.kind === "artist" ? `Треков «${seed.name}» не нашлось` : "Пока не из чего собрать «Поток»" });
          resume();
        } else if (how.after && was.cur) {
          beforeWave = old;
          p.continueWith(batch, { ...CTX, id, name });
          if (m !== mix) void remix();
          if (ranOut) usePlayer.getState().next(); // the track ended while the wave was being picked
          else if (!how.queued) {
            const what = seed?.kind === "track" && seed.id === cur?.id ? "поток по нему" : name;
            useToast.getState().show({ text: `После «${short((cur ?? was.cur).title)}» заиграет ${what}`, action: { label: "Отменить", run: goBack } }, 5000);
          }
        } else {
          beforeWave = old;
          p.playContext(batch, 0, { ...CTX, id, name });
          if (m !== mix) void remix(); // the slider was moved while the wave was being picked
          // from one wave to another: the page and the player say it, nothing of the user's own is lost, ⏮ still goes
          // back (owner 2026-12-22: the note on every switch was annoying)
          if (was.cur && !how.auto && was.ctx?.source !== "wave") useToast.getState().show({ text: `До этого играло «${short(was.cur.title)}»`, action: undo }, 6000);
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
}, { hints: { setNovelty: (_get, v: number) => ({ novelty: v, moved: null }) } });

let starts = 0;
/** the queue ended (or ⏭ on its last track) while a wave that comes after it was being picked */
let ranOut = false;

let seeking = 0; // «ищу треки…» is on

const FIRST_WAIT_MS = 90_000;
/** Waits for the first track of an artist whose music is not here; null: «Отменить». Not `loading`: another wave can be turned on meanwhile. */
async function firstTracks(name: string, ids: string[], dropped: () => boolean): Promise<Track[] | null> {
  let off = false;
  seeking++;
  useFlow.setState({ loading: false });
  useToast.getState().show({ text: `Ищу треки «${short(name)}», заиграет, как скачается первый. Обычно до минуты`, action: { label: "Отменить", run: () => void (off = true) } }, FIRST_WAIT_MS);
  const note = useToast.getState().toast?.id;
  const until = Date.now() + FIRST_WAIT_MS;
  let batch: Track[] = [];
  while (!batch.length && !off && !dropped() && Date.now() < until) {
    await new Promise((ok) => setTimeout(ok, 2500));
    if (!off && !dropped()) batch = await fetchBatch(ids).catch(() => []); // Core busy: asked again
  }
  seeking--;
  if (useToast.getState().toast?.id === note) useToast.getState().hide();
  return off ? null : batch;
}
/** the wave that was asked for did not come, and the one that played has ended meanwhile */
function resume() {
  if (ranOut && usePlayer.getState().context?.source === "wave") void goOn();
  ranOut = false;
}

brain(() => {
  useFlow.subscribe((s, p) => {
    if (s.seed !== p.seed || s.moved !== p.moved) save();
  });
});
/** someone waited for a wave: what went wrong and what to press (CLAUDE.md, «Обратная связь») */
function failed(e: unknown, retry: () => void) {
  const why = e instanceof TypeError || (e as Error)?.name === "TimeoutError" ? "Hearth не отвечает" : "внутренняя ошибка";
  useToast.getState().show({ text: `Не получилось собрать «Поток»: ${why}`, action: { label: "Повторить", run: retry } }, 20_000);
}
const short = (t: string) => (t.length > 32 ? `${t.slice(0, 31)}…` : t);
/** the session of the wave that was replaced by another one */
let beforeWave: Pick<Flow, "played" | "feedback" | "seed" | "moved" | "held"> | null = null;
function goBack() {
  usePlayer.getState().back();
}
// «Вернуть», ⏮ at the start of the wave: the wave that played before goes on with its own seed and reactions
brain(() => {
  usePlayer.subscribe((s, prev) => {
    if (s.context === prev.context || !prev.before || s.before || s.context !== prev.before.context) return;
    if (s.context?.source === "wave" && beforeWave) useFlow.setState(beforeWave);
    beforeWave = null;
  });
});

/** The wave button of the player bar (owner 2026-12-07: pressed by accident, the track was lost). It never cuts the
 * music: the track plays on, the wave follows it; a second press takes it back. */
function waveAfterCurrent_() {
  const p = usePlayer.getState();
  const t = p.current();
  if (!t) return;
  const b = p.before;
  if (p.context?.id === `track:${t.id}` && b?.queue[b.index]?.id === t.id) {
    p.back();
    useToast.getState().show({ text: "Поток отменён, очередь прежняя" }, 4000);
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
async function remix(quiet = false): Promise<void> {
  const { context, queue, index } = usePlayer.getState();
  if (context?.source !== "wave") return;
  const m = ++mix;
  const mine = (t: Track) => !brought.has(t.id);
  remixing++;
  try {
    const batch = await fetchBatch([...queue.slice(0, index + 1), ...queue.slice(index + 1).filter(mine)].map((t) => t.id));
    const now = usePlayer.getState();
    if (m !== mix || now.context !== context || !batch.length || useUpNext.getState().items.length) return;
    const have = new Set([...now.queue.slice(0, now.index + 1), ...now.queue.slice(now.index + 1).filter(mine)].map((t) => t.id));
    now.replaceUpcoming(mine, batch.filter((t) => !have.has(t.id)));
  } catch (e) {
    if (quiet) console.warn("the wave was not picked anew", e); // the old queue plays on, nobody asked for anything
    else if (m === mix && usePlayer.getState().context === context) failed(e, () => void remix());
  } finally {
    remixing--;
  }
}

const PORTION = 5; // short portions: a reaction shows in the wave within a couple of tracks

/** The current track is the last one and ends soon. Before that a wave «by» somebody may give a short portion: finds that
 * fit are being downloaded (recs/circle.py), and it is asked again. */
export function nearlyOver(p: { queue: unknown[]; index: number; positionMs: number; durationMs: number }): boolean {
  return p.queue.length - 1 - p.index <= 0 && p.durationMs > 0 && p.durationMs - p.positionMs < 25_000;
}

/** the slider where the user had it, and it stays there in this wave */
function slideBack_() {
  useFlow.getState().setNovelty(useFlow.getState().novelty);
}

/** where the slider stands: the app's place for it holds only while that wave plays */
export function useNovelty(): number {
  const wave = usePlayer((s) => s.context?.source === "wave");
  return useFlow((s) => (wave ? (s.moved ?? s.novelty) : s.novelty));
}

/** `must`: an answer is needed now. `order`: the queue as it will play before this portion (its tail: the caps and the first transition). */
async function fetchBatch(order: string[], must = true): Promise<Track[]> {
  const f = useFlow.getState();
  const m = mix;
  const { tracks: batch, novelty, instead = [] } = await api.flowNext({
    novelty: f.moved ?? f.novelty,
    held: f.held,
    exclude: [...new Set([...f.played, ...order])],
    recent: order.slice(-10),
    feedback: f.feedback.slice(-40),
    seed: f.seed,
    n: PORTION,
    must,
    skip_skits: usePlayer.getState().settings?.skipSkits ?? false,
  });
  for (const t of batch) brought.add(t.id);
  const now = useFlow.getState();
  if (now.seed === f.seed && instead.join() !== now.instead.join()) useFlow.setState({ instead, insteadAt: instead.length ? Date.now() : 0 });
  // not if the user took the slider meanwhile, or another wave began
  if (novelty != null && m === mix && now.seed === f.seed && !now.held && novelty !== now.moved) {
    // said once per wave, in the line about the wave (lib/flownote.ts); a note over the player was too much (owner 2026-12-24)
    useFlow.setState(now.moved == null ? { moved: novelty, movedAt: Date.now() } : { moved: novelty });
  }
  return batch;
}

/** Two early skips in a row, and every second one after: what is queued was picked before them (2026-12-23, by Clonnex:
 * four skips in 8 s, all four from the portion made before the first), so it is picked anew at once. `again`: the second skip of
 * the same artist with nothing of theirs played through between — they leave the wave, and their queued tracks with them. */
export function turnNow(feedback: { event: string }[], again = false): boolean {
  if (again) return true;
  let n = 0;
  while (n < feedback.length && feedback[feedback.length - 1 - n].event === "skip") n++;
  return n >= 2 && n % 2 === 0;
}

function skippedBefore(t: Track | undefined): boolean {
  const { queue } = usePlayer.getState();
  const a = t?.artists[0];
  const theirs = useFlow.getState().feedback.filter((f) => a && queue.find((q) => q.id === f.track_id)?.artists[0] === a);
  return theirs.at(-1)?.event === "skip" && theirs.at(-2)?.event === "skip";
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
brain(() => {
  sessionListeners.add((e) => {
    if (e.ctx?.source !== "wave") return;
    const event = flowEvent(e, useFlow.getState().played.includes(e.trackId));
    useFlow.setState((s) => ({
      played: [...s.played, e.trackId].slice(-300),
      feedback: event ? [...s.feedback, { track_id: e.trackId, event }].slice(-100) : s.feedback,
    }));
    const t = usePlayer.getState().queue.find((q) => q.id === e.trackId);
    const react = event === "skip" ? "skip" : event === "finish" || event === "replay" ? "finish" : "played";
    if (event === "skip" && turnNow(useFlow.getState().feedback, skippedBefore(t))) {
      if (retune) clearTimeout(retune);
      retune = setTimeout(() => void remix(true), 400);
    }
    if (t?.preview) void api.flowReact(t.id, react).catch(() => {});
  });
});

// endless: when ≤2 tracks are left, append the next portion. A failure here is silent and tried again: nobody waits
// for it until the queue is over (goOn)
let refill: Promise<void> | null = null;
let refillAt = 0;
function more(must = nearlyOver(usePlayer.getState())): Promise<void> {
  const { context, queue } = usePlayer.getState();
  let short = false;
  const m = mix;
  refill ??= fetchBatch(queue.map((t) => t.id), must)
    .then((batch) => {
      short = batch.length < PORTION;
      const now = usePlayer.getState();
      // something was put next meanwhile: the wave waits after it, a late portion would play first
      if (m === mix && now.context === context && batch.length && !useUpNext.getState().items.length) {
        const have = new Set(now.queue.slice(-60).map((t) => t.id)); // a portion asked for by a queue that has changed since
        const fresh = batch.filter((t) => !have.has(t.id));
        if (fresh.length) now.addToQueue(fresh);
      }
    })
    .finally(() => {
      refill = null;
      refillAt = Date.now() + (short ? 10_000 : 3000); // the rest is being downloaded
    });
  return refill;
}
brain(() => {
  usePlayer.subscribe((s) => {
    // no queue yet: it is being restored. Asked for now, the wave did not know what is in it and brought the same songs again (2026-12-24)
    if (!s.queue.length || s.context?.source !== "wave" || refill || remixing || seeking || Date.now() < refillAt) return;
    if (useUpNext.getState().items.length) return; // something is to come after it: the wave plays what it has
    if (s.queue.length - 1 - s.index > 2) return;
    more().catch((e) => console.warn("wave refill", e));
  });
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
      await more(true);
    }
    if (!same()) return;
    if (left() > 0) usePlayer.getState().next();
    else useToast.getState().show({ text: "Поток закончился: подходящих треков больше нет", action: { label: "Поискать ещё", run: () => void goOn() } }, 20_000);
  } catch (e) {
    console.warn("the wave did not go on", e);
    if (same()) failed(e, () => void goOn());
  } finally {
    useFlow.setState({ waitingNext: false });
  }
}

/** A like tells the session (Core itself takes a liked «new» track into the library). */
function onLike_(t: Track, value: number) {
  if (usePlayer.getState().context?.source === "wave")
    useFlow.setState((s) => ({ feedback: [...s.feedback, { track_id: t.id, event: value > 0 ? "like" : "dislike" }] }));
}

// a track / album / playlist ended without repeat → the wave carries on from it
brain(() => {
  queueEndListeners.add((ctx, last) => {
    const f = useFlow.getState();
    if (ctx?.source === "listen" && listening()) return; // the album's next track is still loading
    if (f.loading || seeking) {
      ranOut = true;
      return;
    }
    if (useUpNext.getState().items.length) return playNext();
    if (ctx?.source === "wave" && last) void goOn();
    if (!f.autoWave || !last || ctx?.source === "wave") return;
    const seed: FlowSeed =
      ctx?.source === "artist" && ctx.id
        ? { kind: "artist", name: ctx.id }
        : ctx?.source === "album" && ctx.id
          ? { kind: "album", id: ctx.id, name: ctx.name || last.album || "" }
          : { kind: "track", id: last.id, name: last.title };
    void f.start(seed, usePlayer.getState().queue.map((t) => t.id), { auto: true });
  });
});

// ---------------------------------------------------------------- after the queue (lib/upnext.ts)

export const nextTitle = (n: Next): string => (n.kind === "wave" ? (n.first ? `Поток: ${n.first.title}` : seedTitle(n.seed)) : n.kind === "song" ? n.album.title : n.kind === "list" ? n.ctx.name || "Прежняя очередь" : n.title);

/** «В конец очереди» for what is not a list of library tracks. Nothing plays → it starts now. */
function queueNext_(n: Next, label = `«${nextTitle(n)}»`) {
  const p = usePlayer.getState();
  if (!p.current()) return void turnOn(n);
  const repeat = p.repeat;
  if (repeat !== "off") p.setRepeat("off"); // round and round: the end would never come
  const had = useUpNext.getState().items.filter((x) => x.kind === "wave" && n.kind === "wave");
  useUpNext.getState().add(n);
  // a wave plays: it gives way (plays what it has brought), then goes on after this one (owner 2026-12-21)
  const back: Next | null = p.context?.source === "wave" && n.kind !== "wave" && !useUpNext.getState().items.some(endless) ? { kind: "wave", seed: useFlow.getState().seed } : null;
  if (back) useUpNext.getState().add(back);
  const undo = () => {
    useUpNext.getState().remove(n);
    if (back) useUpNext.getState().remove(back);
    had.forEach((x) => useUpNext.getState().add(x));
    if (repeat !== "off" && usePlayer.getState().repeat === "off") usePlayer.getState().setRepeat(repeat);
  };
  const text = `В конце очереди: ${label}${repeat !== "off" ? ", повтор выключен" : ""}`;
  useToast.getState().show({ text, action: { label: "Отменить", run: undo } }, 6000);
}

/** «Играть следующим» for a release / a song that is not in the library (owner 2026-12-20). Its files are not here yet, so
 * it cannot stand in the queue: the rest of the queue waits after it and goes on when it is over. */
function playAfterThis_(n: Next, label = `«${nextTitle(n)}»`) {
  const p = usePlayer.getState();
  const L = useListen.getState();
  const ctx = p.context;
  if (!p.current() || !ctx) return void turnOn(n);
  const repeat = p.repeat;
  if (repeat !== "off") p.setRepeat("off");
  const { queue, index } = usePlayer.getState();
  const ahead = queue.slice(index + 1);
  const before = useUpNext.getState().items;
  const rest: Next[] = [];
  if (listening() && L.album) {
    // an album that is itself still being fetched: what has not been played of it
    const left = new Set(L.order.slice(Math.max(0, L.done - ahead.length)));
    rest.push({ kind: "song", album: { ...L.album, tracks: L.album.tracks.filter((t) => left.has(t.deezer_id)) } });
    L.stop();
  } else if (ahead.length) rest.push({ kind: "list", tracks: ahead, ctx });
  // the wave goes on after it, unless something already waits there (a second «Играть следующим»: the first one and
  // the wave are in `before`, a new wave here would stand before them and never end)
  else if (ctx.source === "wave" && !before.length) rest.push({ kind: "wave", seed: useFlow.getState().seed });
  p.replaceUpcoming(() => false, []);
  useUpNext.getState().addFirst([n, ...rest]);
  const album = rest[0]?.kind === "song" ? rest[0].album : null;
  const undo = () => {
    const now = usePlayer.getState();
    if (now.context !== ctx || !useUpNext.getState().items.includes(n)) return; // its turn has come already
    useUpNext.getState().clear();
    useUpNext.getState().addFirst([...(album ? rest : []), ...before]);
    if (!album) now.replaceUpcoming(() => true, ahead);
    if (repeat !== "off" && now.repeat === "off") now.setRepeat(repeat);
  };
  useToast.getState().show({ text: `Заиграет следующим: ${label}${repeat !== "off" ? ", повтор выключен" : ""}`, action: { label: "Отменить", run: undo } }, 6000);
}

/** «Играть следующим» for an artist / album / playlist of the library (owner 2026-12-21: an artist put next in a wave
 * played as «Поток: спокойное», and the wave took it for its own). It plays as itself — the player says «Shiny Ruby»,
 * the buttons work as for an artist — and the queue that was there goes on after it, a wave as a wave.
 * One track, or more of what plays now, simply goes into the queue. */
function playNextList_(list: Track[], ctx: PlayContext, label: string) {
  const p = usePlayer.getState();
  if (!p.current()) return p.playContext(list, null, ctx);
  if (list.length === 1 || (p.context?.source === ctx.source && p.context?.id === ctx.id)) {
    p.addNext(list);
    useToast.getState().show({ text: `Заиграет следующим: ${label}` }, 4000);
    return;
  }
  playAfterThis({ kind: "list", tracks: list, ctx }, label);
}

/** library tracks at the end of the queue, also when its rest waits after a release. `ctx` (an album, an artist…): in a
 * wave, or when something waits after the queue, it stands there as itself, before the wave — appended to a wave
 * queue it played as «Поток» and never came, the wave brings new tracks after it (owner 2026-12-21) */
function toQueueEnd_(tracks: Track[], ctx?: PlayContext, label?: string) {
  const p = usePlayer.getState();
  const items = useUpNext.getState().items;
  const own = ctx && p.current() && !(p.context?.source === ctx.source && p.context?.id === ctx.id);
  if (own && (items.length || p.context?.source === "wave")) {
    const last = items.filter((x) => !endless(x)).at(-1);
    if (!(last?.kind === "list" && last.ctx.source === ctx.source && last.ctx.id === ctx.id)) return queueNext({ kind: "list", tracks, ctx }, label);
  }
  if (!useUpNext.getState().append(tracks)) p.addToQueue(tracks);
  if (label) useToast.getState().show({ text: `В конце очереди: ${label}` }, 4000);
}

let stepping = false; // the list goes on by itself: what stands after it stays
const playList = (n: Extract<Next, { kind: "list" }>) => {
  stepping = true;
  usePlayer.getState().playContext(n.tracks, 0, n.ctx);
  stepping = false;
};

/** now, instead of what plays */
async function turnOn_(n: Next): Promise<void> {
  if (n.kind === "list") return usePlayer.getState().playContext(n.tracks, 0, n.ctx);
  if (n.kind === "wave") return useFlow.getState().start(n.seed, [], n.first ? { first: n.first } : {});
  const at = [usePlayer.getState().context, useListen.getState().askedAt];
  try {
    const a = await albumOf(n);
    if (usePlayer.getState().context === at[0] && useListen.getState().askedAt === at[1]) useListen.getState().start(a, 0, n.kind === "release");
  } catch {
    useToast.getState().show({ text: `«${nextTitle(n)}» не включается: каталог не ответил`, action: { label: "Повторить", run: () => void turnOn(n) } });
  }
}

const albumOf = async (n: Exclude<Next, { kind: "wave" | "list" }>): Promise<Listenable> => (n.kind === "song" ? n.album : n.sc ? api.scAlbum(n.id) : api.dzAlbum(n.id));

/** the release whose turn it is: what follows it stays, when its first track changes the player's context */
let expected: string | null = null;
let preparing: Next | null = null;

/** the queue is over: the next of the list */
function playNext() {
  const n = useUpNext.getState().take();
  if (!n) return;
  if (n.kind === "list") return playList(n);
  if (n.kind === "wave") return void useFlow.getState().start(n.seed, usePlayer.getState().queue.map((t) => t.id), { queued: true, after: true, over: true, first: n.first });
  const ctx = usePlayer.getState().context;
  void albumOf(n).then(
    (a) => {
      if (usePlayer.getState().context !== ctx) return;
      expected = ctxId(a);
      useListen.getState().start(a, 0, n.kind === "release");
    },
    () => {
      useToast.getState().show({ text: `«${nextTitle(n)}» не включается: каталог не ответил` });
      if (usePlayer.getState().context === ctx) playNext();
    },
  );
}

// the last track plays: the wave joins it without a pause, a release's first tracks are asked for
brain(() => {
  usePlayer.subscribe((s) => {
    const n = useUpNext.getState().items[0];
    if (!n || !s.playing || !s.queue.length || s.index < s.queue.length - 1 || listening() || useFlow.getState().loading) return;
    if (n.kind === "wave") {
      useUpNext.getState().take();
      void useFlow.getState().start(n.seed, s.queue.map((t) => t.id), { after: true, queued: true, first: n.first });
    } else if (n.kind === "list") {
      // only after the release was removed by hand: back into the queue, without a pause
      if (s.context?.source !== n.ctx.source || s.context.id !== n.ctx.id) return;
      useUpNext.getState().take();
      s.addToQueue(n.tracks);
    } else if (preparing !== n) {
      preparing = n;
      void albumOf(n)
        // what is not here yet starts downloading before its turn (the library ones need nothing)
        .then((a) => {
          const ids = (n.kind === "release" ? a.tracks.filter((t) => !t.in_library) : a.tracks).slice(0, 2).map((t) => t.deezer_id);
          return ids.length ? api.listenPrepare(ids, a.source, a.deezer_id) : null;
        })
        .catch(() => {}); // asked again when its turn comes
    }
  });
});
// another thing was turned on instead of the queue: what stood after it goes with it
brain(() => {
  usePlayer.subscribe((s, prev) => {
    if (s.context === prev.context) return;
    const ours = s.context?.source === "listen" && s.context.id === expected;
    expected = null;
    if (!ours && !stepping) useUpNext.getState().clear();
  });
});
// the release could not be fetched at all: on to what comes after it
brain(() => {
  useListen.subscribe((L, prev) => {
    if (!L.failed || L.failed === prev.failed || !expected) return;
    expected = null;
    if (useUpNext.getState().items.length) playNext();
  });
});

export const waveBy = action("waveBy", (seed: FlowSeed | null) => useFlow.getState().start(seed));

/** «Поток по треку → Включить сейчас»: the track itself opens it. */
function waveFrom_(t: Track) {
  const seed = { kind: "track" as const, id: t.id, name: t.title };
  // «сейчас» by the very track that is on: it has been heard, the wave begins with the next one. It used to play on, as «После этого
  // трека» does, and on pause nothing happened at all (owner 2026-12-24)
  if (usePlayer.getState().current()?.id === t.id) return useFlow.getState().start(seed, [t.id]);
  return useFlow.getState().start(seed, [], { first: t });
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

// each does several things to the queue: whole, where the queue lives (brain/index.ts)
export const waveAfterCurrent = action("waveAfterCurrent", waveAfterCurrent_);
export const onLike = action("onLike", onLike_);
export const queueNext = action("queueNext", queueNext_);
export const playAfterThis = action("playAfterThis", playAfterThis_);
export const playNextList = action("playNextList", playNextList_);
export const toQueueEnd = action("toQueueEnd", toQueueEnd_);
export const slideBack = action("slideBack", slideBack_);
export const waveFrom = action("waveFrom", waveFrom_);
export const turnOn = action("turnOn", turnOn_);
