import { setupMediaSession } from "./mediasession";
import { windowHidden } from "../lib/shown";

import { action, brain, face, HOST, shared, system } from "../brain";
import { api, coverUrl, streamUrl, type Track } from "../lib/api";
import { useToast } from "../lib/toast";
import { engine, type EngineTrack } from "./engine";
import { withoutSkits } from "./short";
import { favoritesShuffle, pickRotation, randomShuffle, smartShuffle, type ShuffleItem } from "./shuffle";

export type ShuffleMode = "smart" | "random" | "favorites";
export type Repeat = "off" | "all" | "one";

export interface PlayContext {
  source: "library" | "playlist" | "album" | "artist" | "search" | "wave" | "radio" | "queue" | "listen";
  id: string | null;
  name: string;
}

export const EQ_PRESETS: Record<string, number[]> = {
  "Плоский": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  "Теплее": [1.5, 2, 2, 1, 0, -0.5, -1, -1.5, -2, -2],
  "Ярче": [-1, -1, -0.5, 0, 0, 0.5, 1.5, 2.5, 3, 3],
  "Чуть больше баса": [3, 3, 2, 1, 0, 0, 0, 0, 0, 0],
  "Вокал": [-1.5, -1.5, -1, 0, 1.5, 2.5, 2.5, 1.5, 0, -0.5],
};

export interface Settings {
  crossfadeSec: number;
  normalize: boolean;
  eqEnabled: boolean;
  eqGains: number[];
  eqPreset: string;
  shuffleMode: ShuffleMode;
  /** shuffled Library / artist and «Поток» leave out skits and intros (player/short.ts). An album or a playlist plays whole. */
  skipSkits: boolean;
  /** interface scale, 0.8–1.5 (Electron zoom) */
  uiScale: number;
}

/** What played before a wave took over: ⏮ at its start and «Вернуть» bring it back, at the same second. */
interface Before {
  queue: Track[];
  original: Track[];
  index: number;
  context: PlayContext | null;
  positionMs: number;
}

interface PlayerState {
  before: Before | null;
  queue: Track[];
  original: Track[];
  index: number;
  context: PlayContext | null;
  shuffle: boolean;
  repeat: Repeat;
  playing: boolean;
  loading: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  settings: Settings;
  restored: boolean;

  current(): Track | null;
  isRotation(): boolean;
  /** startIndex = null: "play this context" (random start when shuffle is on) */
  playContext(tracks: Track[], startIndex: number | null, ctx: PlayContext): void;
  /** the current track plays on, `tracks` come after it instead of the rest of the queue */
  continueWith(tracks: Track[], ctx: PlayContext): void;
  /** back to what played before the wave; false = nothing to go back to */
  back(): boolean;
  playIndex(i: number, reason?: EndReason, fromMs?: number): void;
  toggle(): void;
  play(): void;
  pause(): void;
  next(): void;
  prev(): void;
  seek(ms: number): void;
  seekBy(ms: number): void;
  setShuffle(on: boolean): void;
  cycleRepeat(): void;
  setRepeat(r: Repeat): void;
  setVolume(v: number): void;
  toggleMute(): void;
  addNext(tracks: Track[]): void;
  addToQueue(tracks: Track[]): void;
  removeAt(i: number): void;
  /** what comes after the current track: the ones `keep` says yes to, then `tracks` */
  replaceUpcoming(keep: (t: Track) => boolean, tracks: Track[]): void;
  move(from: number, to: number): void;
  patchTrack(id: string, patch: Partial<Track>): void;
  /** the current track had no file: `t` (the same one, or a copy from the cache) plays in its place */
  replaceMissing(id: string, t: Track): void;
  /** it was not found either: on to the next one in the queue, if there is one */
  skipMissing(id: string): void;
  updateSettings(s: Partial<Settings>): void;
  restore(byId: Map<string, Track>): Promise<void>;
}

type EndReason = "finished" | "skipped" | "stopped" | "next_auto";

function stamp() {
  try {
    localStorage.setItem("hearth.queue.at", String(Date.now()));
  } catch {
    /* storage unavailable */
  }
}

const LS_KEY = "hearth.player.v1";
const RECENT_KEY = "hearth.recent.v1";

const toEngine = (t: Track): EngineTrack => ({ id: t.id, url: streamUrl(t.id, t.file), replaygain: t.replaygain, rate: t.play_rate });

function loadJSON<T>(k: string, fallback: T): T {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function saveJSON(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}

// ---- recent plays (for smart shuffle down-weighting) ----------------------------------------
function recentWeights(): Map<string, number> {
  const ids = loadJSON<string[]>(RECENT_KEY, []);
  const m = new Map<string, number>();
  ids.forEach((id, i) => m.set(id, Math.max(m.get(id) ?? 0, 1 - i / ids.length)));
  return m;
}
function pushRecent(id: string) {
  const ids = loadJSON<string[]>(RECENT_KEY, []).filter((x) => x !== id);
  ids.unshift(id);
  saveJSON(RECENT_KEY, ids.slice(0, 150));
}

const asItem = (t: Track): ShuffleItem & { t: Track } => ({
  id: t.id,
  artist: t.artists[0] ?? "",
  album: t.album_id,
  liked: t.liked,
  t,
});

function shuffled(tracks: Track[], mode: ShuffleMode): Track[] {
  const items = tracks.map(asItem);
  const out =
    mode === "smart" ? smartShuffle(items, recentWeights()) : mode === "favorites" ? favoritesShuffle(items) : randomShuffle(items);
  return out.map((x) => x.t);
}

// ---- weighted rotation (shuffle + repeat all) ---------------------------------------------------
const LOOKAHEAD = 5;
const HISTORY = 20;
const rot = { last: new Map<string, number>(), clock: 0 };

function markRotation(id: string) {
  rot.clock += 1;
  rot.last.set(id, rot.clock);
}

/** Keep LOOKAHEAD weighted picks after `index`; trims old history. Returns the new queue/index. */
function fillRotation(queue: Track[], index: number, pool: Track[]): { queue: Track[]; index: number } {
  const cut = Math.max(0, index - HISTORY);
  const q = queue.slice(cut);
  let i = index - cut;
  const sim = new Map(rot.last);
  let clock = rot.clock;
  if (q[i]) sim.set(q[i].id, clock); // the current track counts as "playing now"
  for (let k = i + 1; k < q.length; k++) sim.set(q[k].id, ++clock); // already planned picks count as played
  const src = pool.length ? pool : q;
  while (q.length - i - 1 < LOOKAHEAD && src.length) {
    const t = pickRotation(src, sim, clock + 1);
    if (!t) break;
    q.push(t);
    sim.set(t.id, ++clock);
  }
  return { queue: q, index: i };
}

// ---- play-event bookkeeping (SPEC §8) -----------------------------------------------------------
/** Tracks that failed to load lately (file not on this device yet, bad file): stepped over when picking the next
 * one. Forgotten after a while — sync may bring the file. Choosing such a track by hand still tries it. */
const unplayable = new Map<string, number>();
const UNPLAYABLE_MS = 10 * 60_000;
function markUnplayable(id: string) {
  unplayable.set(id, Date.now());
}
function isUnplayable(id: string | undefined): boolean {
  if (!id) return false;
  const at = unplayable.get(id);
  if (at === undefined) return false;
  if (Date.now() - at < UNPLAYABLE_MS) return true;
  unplayable.delete(id);
  return false;
}

let session: { trackId: string; startedAt: number; listenedMs: number; lastPos: number; durationMs: number } | null = null;

function beginSession(t: Track) {
  session = { trackId: t.id, startedAt: Date.now(), listenedMs: 0, lastPos: 0, durationMs: t.duration_ms };
  pushRecent(t.id);
  markRotation(t.id);
}

/** «Поток» and friends listen to how each play ended (early skip / finished). */
export interface SessionEnd {
  trackId: string;
  reason: EndReason;
  listenedMs: number;
  durationMs: number;
  ctx: PlayContext | null;
}
export const sessionListeners = new Set<(e: SessionEnd) => void>();
/** A library track the user turned on has no file here: the listener (lib/listen.ts) gets it again and puts it in with
 * `replaceMissing`, or gives up with `skipMissing`. */
export const missingFileListeners = new Set<(t: Track) => void>();
/** The queue ran out (no repeat): «Поток» may carry on from what was playing. */
export const queueEndListeners = new Set<(ctx: PlayContext | null, last: Track | null) => void>();

/** for check scripts (main.tsx): the current track counts as heard in full */
export const heardInFull = action("heardInFull", () => {
  if (session) session.listenedMs = session.durationMs;
});

function endSession(reason: EndReason, ctx: PlayContext | null) {
  const s = session;
  session = null;
  if (!s || s.listenedMs < 1000) return;
  // a "skip" in the last 5% is really a finish
  if (reason === "skipped" && s.listenedMs > s.durationMs * 0.95) reason = "finished";
  for (const l of sessionListeners) l({ trackId: s.trackId, reason, listenedMs: s.listenedMs, durationMs: s.durationMs, ctx });
  queueEvent({
    id: crypto.randomUUID(),
    track_id: s.trackId,
    started_at: s.startedAt,
    listened_ms: Math.round(s.listenedMs),
    duration_ms: s.durationMs,
    end_reason: reason,
    source: ctx?.source ?? "library",
    context_id: ctx?.id ?? null,
  });
}

// Offline buffer: events go to localStorage first and leave it only once Core confirmed them
// (the id makes a re-send after a lost response harmless).
type PendingEvent = Parameters<typeof api.playEvent>[0];
const PENDING_KEY = "hearth.pendingEvents";
let flushing = false;
function queueEvent(ev: PendingEvent) {
  saveJSON(PENDING_KEY, [...loadJSON<PendingEvent[]>(PENDING_KEY, []), ev].slice(-5000));
  void flushEvents();
}
export async function flushEvents() {
  if (flushing) return;
  flushing = true;
  try {
    for (;;) {
      const ev = loadJSON<PendingEvent[]>(PENDING_KEY, [])[0];
      if (!ev) break;
      await api.playEvent(ev);
      saveJSON(PENDING_KEY, loadJSON<PendingEvent[]>(PENDING_KEY, []).filter((e) => e.id !== ev.id));
    }
  } catch {
    setTimeout(() => void flushEvents(), 30_000);
  } finally {
    flushing = false;
  }
}
// closing the window mid-track still records what was heard
brain(() => {
  window.addEventListener("beforeunload", () => endSession("stopped", usePlayer.getState().context));
  setTimeout(() => void flushEvents(), 3000);
});

const saved = loadJSON<{
  queue: string[];
  original: string[];
  index: number;
  positionMs: number;
  context: PlayContext | null;
  shuffle: boolean;
  repeat: Repeat;
  volume: number;
  muted: boolean;
  settings: Settings;
  rot?: { clock: number; last: [string, number][] };
} | null>(LS_KEY, null);
if (saved?.rot) {
  rot.clock = saved.rot.clock;
  rot.last = new Map(saved.rot.last);
}

const defaultSettings: Settings = {
  crossfadeSec: 2,
  normalize: true,
  eqEnabled: false,
  eqGains: [...EQ_PRESETS["Плоский"]],
  eqPreset: "Плоский",
  shuffleMode: "smart",
  skipSkits: true,
  uiScale: 1,
};

export const UI_SCALES = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
export const applyScale = (f: number) => window.hearth?.zoom?.set(f);

/** a wave is an order of its own: going round and round mixed its tracks in again */
const isRotation = (s: PlayerState) => s.shuffle && s.repeat === "all" && s.context?.source !== "wave" && s.context?.source !== "radio";

export const usePlayer = shared<PlayerState>("player", (set, get, store) => {
  /** The queue position that follows `index` (repeat / rotation aware). */
  const after = (index: number): number | null => {
    const { queue, repeat } = get();
    if (!queue.length) return null;
    if (get().isRotation()) return index + 1 < queue.length ? index + 1 : null;
    if (repeat === "one") return index;
    if (index + 1 < queue.length) return index + 1;
    return repeat === "all" ? 0 : null;
  };
  /** Like `after`, but steps over tracks that just failed to load (file not on this device, etc.). */
  const playableAfter = (index: number): number | null => {
    const q = get().queue;
    let i = after(index);
    for (let n = 0; i !== null && isUnplayable(q[i]?.id) && n < q.length; n++) i = after(i);
    return i !== null && !isUnplayable(q[i]?.id) ? i : null;
  };
  const nextIndex = (): number | null => playableAfter(get().index);
  /** queue index of the track handed to the engine as "next" (it may have skipped broken ones) */
  let scheduledIndex: number | null = null;

  // a seek while the chosen track is still decoding (the engine holds the old one): done once it starts
  let seekWhenReady: { id: string; ms: number } | null = null;
  const start = (t: Track, fromMs = 0) =>
    engine.play(toEngine(t), fromMs / 1000).then(() => {
      if (get().queue[get().index]?.id !== t.id) return;
      const w = seekWhenReady;
      seekWhenReady = null;
      if (w?.id === t.id && engine.currentId() === t.id) get().seek(w.ms);
      scheduleNext();
    });

  /** On from a track that can't be played. If this one has no file either it is stepped over too: only a track the
   * user turned on is looked for again (a library that is not synced yet would be searched for track by track). */
  let steppedTo: string | null = null;
  const stepTo = (i: number) => {
    get().playIndex(i, "skipped");
    steppedTo = get().current()?.id ?? null;
  };

  const snapshot = (): Before | null => {
    const s = get();
    return s.queue[s.index] ? { queue: s.queue, original: s.original, index: s.index, context: s.context, positionMs: s.positionMs } : null;
  };

  const refill = () => {
    if (!get().isRotation()) return;
    const { queue, index, original, context, settings } = get();
    set(fillRotation(queue, index, withoutSkits(original, context, settings.skipSkits)));
  };

  /** Re-derive the upcoming queue after shuffle/repeat changes, keeping the current track. */
  const rebuild = () => {
    const { queue, index, original, shuffle, settings, context } = get();
    const cur = queue[index];
    const base = original.length ? original : queue;
    if (get().isRotation()) {
      set(fillRotation(queue.slice(0, index + 1), index, withoutSkits(base, context, settings.skipSkits)));
    } else if (shuffle) {
      const rest = withoutSkits(base, context, settings.skipSkits).filter((t) => t.id !== cur?.id);
      set({ queue: cur ? [cur, ...shuffled(rest, settings.shuffleMode)] : shuffled(rest, settings.shuffleMode), index: 0 });
    } else {
      const i = cur ? base.findIndex((t) => t.id === cur.id) : 0;
      set({ queue: base, index: Math.max(0, i) });
    }
    if (!original.length) set({ original: base });
    scheduleNext();
    persist();
  };

  const scheduleNext = () => {
    const { queue, index, shuffle, settings } = get();
    const ni = nextIndex();
    const cur = queue[index];
    scheduledIndex = ni;
    if (ni === null || !cur) {
      void engine.setNext(null, false);
      return;
    }
    const nx = queue[ni];
    // sequential listening inside one album = gapless (crossfade off there, SPEC §7.3)
    const sameAlbumSequential =
      !shuffle &&
      !!cur.album_id &&
      cur.album_id === nx.album_id &&
      (cur.disc_no ?? 1) === (nx.disc_no ?? 1) &&
      cur.track_no != null &&
      nx.track_no === cur.track_no + 1;
    void engine.setNext(toEngine(nx), sameAlbumSequential || settings.crossfadeSec === 0 || ni === index);
  };

  engine.on((e) => {
    if (e.type === "advance") {
      const q = get().queue;
      // the engine says WHICH track it started: show that one. Falling back to «the next by order» showed a
      // different track than the one playing when the queue changed after the next one was preloaded
      // (a «Поток» portion appended, a broken track skipped) — 2026-12-04
      const at = (i: number | null) => (i !== null && q[i]?.id === e.trackId ? i : null);
      const after = q.findIndex((t, i) => i > get().index && t.id === e.trackId);
      const anywhere = after >= 0 ? after : q.findIndex((t) => t.id === e.trackId);
      const ni = at(scheduledIndex) ?? at(nextIndex()) ?? (anywhere >= 0 ? anywhere : nextIndex());
      endSession("finished", get().context);
      if (ni !== null) {
        set({ index: ni });
        beginSession(get().queue[ni]);
        refill();
      }
      scheduleNext();
      persist();
    } else if (e.type === "ended") {
      endSession("finished", get().context);
      // the sound knew of nothing to follow, the queue does: it goes on, a wave must not take its place (2026-12-25)
      const ni = nextIndex();
      if (ni !== null) {
        console.warn("the sound ended before the queue: going on");
        return get().playIndex(ni, "finished");
      }
      set({ playing: false, positionMs: 0 });
      engine.pause();
      const last = get().queue[get().index] ?? null;
      for (const l of queueEndListeners) l(get().context, last);
    } else if (e.type === "loading") {
      set({ loading: e.trackId !== null });
    } else if (e.type === "nextError") {
      console.warn("next track can't be played, skipping it", e.trackId, e.error);
      void api.playbackError(e.trackId, `next: ${String(e.error)}`, get().context?.source).catch(() => {});
      markUnplayable(e.trackId);
      scheduleNext(); // the one after it (or nothing: then the queue really ends)
    } else if (e.type === "error") {
      console.error("playback error", e.trackId, e.error);
      void api.playbackError(e.trackId, String(e.error), get().context?.source).catch(() => {});
      set({ loading: false });
      markUnplayable(e.trackId);
      const gone = get().current();
      const wave = get().context?.source === "wave" || get().context?.source === "radio"; // picked by the program: just the next one
      if (!wave && /HTTP 404/.test(String(e.error)) && gone?.id === e.trackId && !gone.preview && steppedTo !== gone.id && missingFileListeners.size) {
        set({ playing: false });
        for (const l of missingFileListeners) l(gone);
        return;
      }
      // skip unplayable tracks; each one is tried once, so a whole broken queue ends instead of spinning
      const ni = nextIndex();
      const moving = ni !== null && ni !== get().index;
      // said, not just skipped (owner 2026-12-11: a track that could not load left the player silent, ▶ dead)
      const t = get().queue.find((q) => q.id === e.trackId);
      const why = /HTTP 404/.test(String(e.error)) ? "файла нет на этом устройстве" : "файл не читается";
      useToast.getState().show({ text: `«${t?.title ?? "Трек"}» не включается: ${why}${moving ? ", играю следующий" : ""}` });
      if (moving)
        setTimeout(() => stepTo(ni), 300);
      else set({ playing: false });
    }
  });

  let saved3 = "";
  let settled = false;
  const persist = () => {
    const s = get();
    const now = JSON.stringify({
      queue: s.queue.map((t) => t.id),
      original: s.original.map((t) => t.id),
      index: s.index,
      positionMs: s.positionMs,
      context: s.context,
      shuffle: s.shuffle,
      repeat: s.repeat,
      volume: s.volume,
      muted: s.muted,
      settings: s.settings,
      rot: { clock: rot.clock, last: [...rot.last.entries()].slice(-500) },
    });
    if (!s.queue.length && saved?.queue.length && !settled) return; // not restored yet: the queue that is kept must not be wiped
    if (now === saved3) return; // it was written every 3 s on pause too
    saved3 = now;
    stamp(); // only with what is really written
    try {
      localStorage.setItem(LS_KEY, now);
    } catch {
      /* storage unavailable */
    }
  };

  // position polling + listened-time accounting + periodic persistence
  let lastSave = 0;
  let soundUnderPause = 0; // polls in a row where «paused» is shown but the engine plays
  // 5 times a second while it plays and is seen; hidden: twice; silence: once
  const pace = () => (!get().playing && !get().loading && !engine.playing ? 1000 : typeof document !== "undefined" && windowHidden() ? 500 : 200);
  let poll: ReturnType<typeof setTimeout> | undefined;
  const again = () => {
    clearTimeout(poll);
    poll = setTimeout(look, pace());
  };
  const look = () => {
    again();
    const pos = engine.position() * 1000;
    const playing = engine.playing;
    // safety net (owner 2026-12-05, Windows: sound under «paused» after many skips in «Поток»): what the button
    // shows is what the user asked for — after 1 s of disagreement the engine follows it
    soundUnderPause = playing && !get().playing && !get().loading ? soundUnderPause + 1 : 0;
    if (soundUnderPause >= 5) {
      console.warn("engine played while paused: pausing it");
      soundUnderPause = 0;
      void engine.pause();
    }
    if (session && playing && engine.currentId() === session.trackId) {
      const d = pos - session.lastPos;
      if (d > 0 && d < 1500) session.listenedMs += d;
      session.lastPos = pos;
    }
    // `playing` reflects user intent (set by play/pause); suspend()/resume() are async and would flicker it
    // the store (→ seek bar) moves in 0.5 s steps: the time label still turns exactly on the second, and the bar
    // moves ~1 px per 0.5 s on a 3-min track anyway. 5 updates/s cost a re-render + a window frame each.
    if (engine.currentId() && engine.currentId() !== get().current()?.id && get().loading) {
      /* the chosen track is decoding: the old one's position is not its position */
    } else if (engine.currentId()) {
      const dur = engine.duration() * 1000;
      const st = get();
      if (Math.floor(pos / 500) !== Math.floor(st.positionMs / 500) || dur !== st.durationMs) set({ positionMs: pos, durationMs: dur });
    }
    else if (get().playing && !get().loading) set({ playing: false });
    if (Date.now() - lastSave > 10_000) {
      lastSave = Date.now();
      persist();
    }
  };
  poll = setTimeout(look, 200);
  store.subscribe((s, was) => {
    if (s.playing === was.playing && s.loading === was.loading) return;
    clearTimeout(poll);
    poll = setTimeout(look, 150); // paused: where exactly; started: at once, not after the second of silence
  });
  window.addEventListener("beforeunload", () => {
    endSession("stopped", get().context);
    persist();
  });

  const s0 = { ...defaultSettings, ...(saved?.settings ?? {}) };
  engine.crossfadeSec = s0.crossfadeSec;
  engine.normalize = s0.normalize;
  engine.setEq(s0.eqGains, s0.eqEnabled);
  engine.setVolume(saved?.muted ? 0 : (saved?.volume ?? 0.8));

  return {
    before: null,
    queue: [],
    original: [],
    index: 0,
    context: saved?.context ?? null,
    shuffle: saved?.shuffle ?? false,
    repeat: saved?.repeat ?? "off",
    playing: false,
    loading: false,
    positionMs: saved?.positionMs ?? 0,
    durationMs: 0,
    volume: saved?.volume ?? 0.8,
    muted: saved?.muted ?? false,
    settings: s0,
    restored: false,

    current: () => get().queue[get().index] ?? null,
    isRotation: () => isRotation(get()),

    playContext(tracks, startIndex, ctx) {
      if (!tracks.length) return;
      const { shuffle, settings } = get();
      // a random start in a shuffled Library / artist is not an intro either
      const long = shuffle && startIndex == null ? withoutSkits(tracks, ctx, settings.skipSkits) : tracks;
      const si = startIndex ?? (shuffle ? tracks.indexOf(long[Math.floor(Math.random() * long.length)]) : 0);
      const start = tracks[Math.max(0, Math.min(si, tracks.length - 1))];
      let queue = tracks;
      let index = si;
      if (ctx.source === "wave" || ctx.source === "radio") {
        // already a curated order: never shuffle or rotate it
      } else if (get().isRotation()) {
        queue = [start];
        index = 0;
      } else if (shuffle) {
        const rest = withoutSkits(tracks, ctx, settings.skipSkits, start).filter((t) => t !== start);
        queue = [start, ...shuffled(rest, settings.shuffleMode)];
        index = 0;
      }
      const before = ctx.source === "wave" || ctx.source === "radio" ? snapshot() : null;
      endSession("stopped", get().context);
      set({ original: tracks, queue, index, context: ctx, before });
      refill();
      get().playIndex(get().index, "stopped");
    },

    continueWith(tracks, ctx) {
      const before = snapshot();
      if (!before || !tracks.length) return;
      const cur = before.queue[before.index];
      set({ queue: [cur, ...tracks], original: [cur, ...tracks], index: 0, context: ctx, before });
      scheduleNext();
      persist();
    },

    back() {
      const b = get().before;
      const t = b?.queue[b.index];
      if (!b || !t) return false;
      const same = get().current()?.id === t.id;
      if (!same) endSession("stopped", get().context);
      set({ queue: b.queue, original: b.original, index: b.index, context: b.context, before: null });
      if (same) scheduleNext(); // it never stopped: only what comes after it changes
      else {
        set({ positionMs: b.positionMs, durationMs: t.duration_ms, playing: true });
        beginSession(t);
        if (session) session.lastPos = b.positionMs;
        void start(t, b.positionMs);
      }
      persist();
      return true;
    },

    playIndex(i, reason = "skipped", fromMs = 0) {
      const t = get().queue[i];
      if (!t) return;
      if (session) endSession(reason, get().context);
      set({ index: i, positionMs: fromMs, durationMs: t.duration_ms, playing: true });
      beginSession(t);
      refill();
      seekWhenReady = null;
      steppedTo = null;
      void start(t, fromMs);
      persist();
    },

    toggle() {
      get().playing ? get().pause() : get().play();
    },
    play() {
      const t = get().current();
      if (!t) return;
      if (engine.currentId() !== t.id) {
        // first play after restore: resume from saved position
        steppedTo = null;
        beginSession(t);
        set({ playing: true });
        void start(t, get().positionMs);
      } else {
        void engine.resume();
        set({ playing: true });
      }
    },
    pause() {
      void engine.pause();
      set({ playing: false });
      persist();
    },
    next() {
      if (get().isRotation()) refill();
      const { index, queue, repeat } = get();
      // like auto-advance, but «repeat one» still moves on, and known-broken tracks are stepped over
      let i: number | null = index + 1 < queue.length ? index + 1 : repeat !== "off" && queue.length ? 0 : null;
      for (let n = 0; i !== null && isUnplayable(queue[i]?.id) && n < queue.length; n++)
        i = i + 1 < queue.length ? i + 1 : repeat !== "off" ? 0 : null;
      if (i !== null) return get().playIndex(i, "skipped");
      // the last one (a single track from the search: ⏭ did nothing): what would come after it by itself — the
      // wave, or the album's next track that is still loading
      const last = queue[index];
      if (last && !get().loading) for (const l of queueEndListeners) l(get().context, last);
    },
    prev() {
      const { index } = get();
      const wave = get().context?.source === "wave" || get().context?.source === "radio";
      if (index === 0 && wave && engine.position() <= 3 && get().back()) return;
      if (engine.position() > 3 || index === 0) get().seek(0);
      else get().playIndex(index - 1, "skipped");
    },
    seek(ms) {
      const cur = get().current()?.id;
      if (!engine.currentId() || (cur && engine.currentId() !== cur)) {
        if (cur && get().loading) seekWhenReady = { id: cur, ms };
        set({ positionMs: ms });
        return;
      }
      engine.seek(ms / 1000);
      if (session) session.lastPos = ms;
      set({ positionMs: ms });
    },
    seekBy(ms) {
      const cur = engine.currentId() && engine.currentId() === get().current()?.id ? engine.position() * 1000 : get().positionMs;
      get().seek(Math.max(0, Math.min(cur + ms, get().durationMs - 500)));
    },

    setShuffle(on) {
      set({ shuffle: on });
      rebuild();
    },
    cycleRepeat() {
      const r = get().repeat;
      get().setRepeat(r === "off" ? "all" : r === "all" ? "one" : "off");
    },
    setRepeat(r) {
      const wasRotation = get().isRotation();
      set({ repeat: r });
      if (wasRotation !== get().isRotation()) rebuild();
      else {
        scheduleNext();
        persist();
      }
    },
    setVolume(v) {
      v = Math.max(0, Math.min(1, v));
      set({ volume: v, muted: false });
      engine.setVolume(v);
    },
    toggleMute() {
      const m = !get().muted;
      set({ muted: m });
      engine.setVolume(m ? 0 : get().volume);
    },

    addNext(tracks) {
      const { queue, index, original } = get();
      const q = [...queue.slice(0, index + 1), ...tracks, ...queue.slice(index + 1)];
      set({ queue: q, original: original.length ? [...original, ...tracks] : q });
      scheduleNext();
      persist();
    },
    addToQueue(tracks) {
      const { queue, original } = get();
      set({ queue: [...queue, ...tracks], original: [...original, ...tracks] });
      if (get().index === queue.length - 1) scheduleNext();
      persist();
    },
    removeAt(i) {
      const { queue, index } = get();
      if (i === index) return; // can't remove what's playing
      const q = queue.filter((_, k) => k !== i);
      set({ queue: q, index: i < index ? index - 1 : index });
      scheduleNext();
      persist();
    },
    replaceUpcoming(keep, tracks) {
      const { queue, index } = get();
      const q = [...queue.slice(0, index + 1), ...queue.slice(index + 1).filter(keep), ...tracks];
      set({ queue: q, original: q });
      scheduleNext();
      persist();
    },
    move(from, to) {
      const { queue, index } = get();
      if (from === to) return;
      const q = queue.slice();
      const [it] = q.splice(from, 1);
      q.splice(to, 0, it);
      let ni = index;
      if (from === index) ni = to;
      else if (from < index && to >= index) ni = index - 1;
      else if (from > index && to <= index) ni = index + 1;
      set({ queue: q, index: ni });
      scheduleNext();
      persist();
    },
    patchTrack(id, patch) {
      const cur = get().current();
      const upd = (arr: Track[]) => arr.map((t) => (t.id === id ? { ...t, ...patch } : t));
      set({ queue: upd(get().queue), original: upd(get().original) });
      if (!("file" in patch)) return;
      const t = get().current();
      // the one that sounds now got another file («Не та версия», a swap): it goes on in the new one from the same
      // place, paused stays paused; not a skip (owner 2026-12-10: the old version kept playing and showing)
      if (t && cur?.id === id && cur.file !== t.file && engine.currentId() === id) {
        const ms = Math.min(engine.position() * 1000, Math.max(0, t.duration_ms - 1000));
        set({ positionMs: ms, durationMs: t.duration_ms });
        void engine.play(toEngine(t), ms / 1000, get().playing).then(() => {
          if (get().queue[get().index]?.id === id) scheduleNext();
        });
        return;
      }
      scheduleNext(); // it may be the next one: the new file, not the old
    },
    replaceMissing(id, t) {
      unplayable.delete(id);
      if (get().current()?.id !== id) return;
      const upd = (arr: Track[]) => arr.map((x) => (x.id === id ? t : x));
      set({ queue: upd(get().queue), original: upd(get().original) });
      get().playIndex(get().index, "stopped");
    },
    skipMissing(id) {
      const ni = nextIndex();
      if (get().current()?.id === id && ni !== null && ni !== get().index) stepTo(ni);
    },
    updateSettings(p) {
      const s = { ...get().settings, ...p };
      set({ settings: s });
      engine.crossfadeSec = s.crossfadeSec;
      engine.normalize = s.normalize;
      engine.setEq(s.eqGains, s.eqEnabled);
      if ("crossfadeSec" in p) scheduleNext();
      if ("skipSkits" in p && get().shuffle) rebuild();
      persist();
    },
    async restore(byId) {
      if (get().restored) return;
      set({ restored: true });
      const ids = saved?.queue ?? [];
      // finds of «Поток» are not in the library: closed in the middle of one, Hearth opened at the next track, at the find's second
      const away = [...new Set([...ids, ...(saved?.original ?? [])])].filter((id) => !byId.has(id));
      const more = new Map((away.length ? await api.tracksByIds(away).catch(() => []) : []).map((t) => [t.id, t]));
      settled = true;
      if (get().queue.length) return; // something was turned on meanwhile
      const pick = (l: string[]) => l.map((id) => byId.get(id) ?? more.get(id)).filter(Boolean) as Track[];
      const queue = pick(ids);
      const at = saved?.index ?? 0;
      const index = Math.max(0, Math.min(pick(ids.slice(0, at)).length, queue.length - 1)); // gone ones before it do not count
      const cur = queue[index];
      set({ queue, original: pick(saved?.original ?? []), index, durationMs: cur?.duration_ms ?? 0, ...(cur?.id === ids[at] ? {} : { positionMs: 0 }) });
    },
  };
}, {
  pure: (get) => ({ current: () => get().queue[get().index] ?? null, isRotation: () => isRotation(get()) }),
  hints: {
    play: () => ({ playing: true }),
    pause: () => ({ playing: false }),
    toggle: (get) => ({ playing: !get().playing }),
    seek: (_get, ms: number) => ({ positionMs: ms }),
    setVolume: (_get, v: number) => ({ volume: Math.max(0, Math.min(1, v)), muted: false }),
    toggleMute: (get) => ({ muted: !get().muted }),
    setShuffle: (_get, on: boolean) => ({ shuffle: on }),
    updateSettings: (get, p: Partial<Settings>) => ({ settings: { ...get().settings, ...p } }),
  },
});

// ---- the interface's scale: of this window -------------------------------------------------------
face(() => {
  const scale = usePlayer.getState().settings.uiScale;
  if (scale !== 1) applyScale(scale);
  usePlayer.subscribe((s, was) => {
    if (s.settings.uiScale !== was.settings.uiScale) applyScale(s.settings.uiScale);
  });
  window.hearth?.zoom?.onKey((dir) => {
    const { settings, updateSettings } = usePlayer.getState();
    const i = UI_SCALES.findIndex((v) => Math.abs(v - settings.uiScale) < 0.01);
    updateSettings({ uiScale: dir === 0 ? 1 : UI_SCALES[Math.max(0, Math.min(UI_SCALES.length - 1, (i < 0 ? 2 : i) + dir))] });
  });
});

// ---- OS integration: MPRIS (Linux, via main process) and MediaSession ----------------------------
/** the system hears of it from where the queue lives too: without a window nobody else would tell it */
system(() => {
  const toSystem =
    // the flag is for checking it on Linux (scripts/mediakeyscheck.mjs)
    !HOST && window.hearth && (window.hearth.platform !== "linux" || localStorage.getItem("hearth.mediasession"))
      ? setupMediaSession((type, value) => {
          const p = usePlayer.getState();
          if (type === "seekTo") p.seek(value ?? 0);
          else p[type]();
        })
      : null;
  let lastNp = "";
  let telling: ReturnType<typeof setTimeout> | undefined;
  const tellSystem = () => {
    telling = undefined;
    const s = usePlayer.getState();
    const t = s.current();
    const np = {
      trackId: t?.id ?? null,
      title: t?.title ?? "",
      artists: t?.artists ?? [],
      album: t?.album ?? "",
      artUrl: coverUrl(t?.cover, 512),
      durationMs: s.durationMs || t?.duration_ms || 0,
      positionMs: s.positionMs,
      playing: s.playing,
      volume: s.muted ? 0 : s.volume,
      shuffle: s.shuffle,
      repeat: s.repeat,
    };
    const key = JSON.stringify({ ...np, positionMs: Math.round(np.positionMs / 1000) });
    if (key !== lastNp) {
      lastNp = key;
      window.hearth?.nowPlaying(np);
      toSystem?.(np);
    }
  };
  // when something changes, not twice a second all day long
  usePlayer.subscribe(() => {
    telling ??= setTimeout(tellSystem, 250);
  });
  tellSystem();

  window.hearth?.onPlayerCmd((cmd) => {
    const p = usePlayer.getState();
    switch (cmd.type) {
      case "play":
        return p.play();
      case "pause":
        return p.pause();
      case "toggle":
        return p.toggle();
      case "next":
        return p.next();
      case "prev":
        return p.prev();
      case "seekBy":
        return p.seekBy(cmd.value as number);
      case "seekTo":
        return p.seek(cmd.value as number);
      case "volume":
        return p.setVolume(cmd.value as number);
      case "shuffle":
        return p.setShuffle(cmd.value as boolean);
      case "repeat":
        return p.setRepeat(cmd.value as Repeat);
    }
  });
});
