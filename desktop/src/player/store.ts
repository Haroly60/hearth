import { create } from "zustand";

import { api, coverUrl, streamUrl, type Track } from "../lib/api";
import { engine, type EngineTrack } from "./engine";
import { favoritesShuffle, randomShuffle, smartShuffle, type ShuffleItem } from "./shuffle";

export type ShuffleMode = "smart" | "random" | "favorites";
export type Repeat = "off" | "all" | "one";

export interface PlayContext {
  source: "library" | "playlist" | "album" | "artist" | "search" | "wave" | "radio" | "queue";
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
}

interface PlayerState {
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
  playContext(tracks: Track[], startIndex: number, ctx: PlayContext): void;
  playIndex(i: number, reason?: EndReason): void;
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
  move(from: number, to: number): void;
  patchTrack(id: string, patch: Partial<Track>): void;
  updateSettings(s: Partial<Settings>): void;
  restore(byId: Map<string, Track>): void;
}

type EndReason = "finished" | "skipped" | "stopped" | "next_auto";

const LS_KEY = "hearth.player.v1";
const RECENT_KEY = "hearth.recent.v1";

const toEngine = (t: Track): EngineTrack => ({ id: t.id, url: streamUrl(t.id), replaygain: t.replaygain });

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

// ---- play-event bookkeeping (SPEC §8) -----------------------------------------------------------
let session: { trackId: string; startedAt: number; listenedMs: number; lastPos: number; durationMs: number } | null = null;

function beginSession(t: Track) {
  session = { trackId: t.id, startedAt: Date.now(), listenedMs: 0, lastPos: 0, durationMs: t.duration_ms };
  pushRecent(t.id);
}

function endSession(reason: EndReason, ctx: PlayContext | null) {
  const s = session;
  session = null;
  if (!s || s.listenedMs < 1000) return;
  // a "skip" in the last 5% is really a finish
  if (reason === "skipped" && s.listenedMs > s.durationMs * 0.95) reason = "finished";
  api
    .playEvent({
      track_id: s.trackId,
      started_at: s.startedAt,
      listened_ms: Math.round(s.listenedMs),
      duration_ms: s.durationMs,
      end_reason: reason,
      source: ctx?.source ?? "library",
      context_id: ctx?.id ?? null,
    })
    .catch(() => {
      /* Core restarts are rare; drop rather than block playback */
    });
}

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
} | null>(LS_KEY, null);

const defaultSettings: Settings = {
  crossfadeSec: 2,
  normalize: true,
  eqEnabled: false,
  eqGains: [...EQ_PRESETS["Плоский"]],
  eqPreset: "Плоский",
  shuffleMode: "smart",
};

export const usePlayer = create<PlayerState>((set, get) => {
  const nextIndex = (): number | null => {
    const { index, queue, repeat } = get();
    if (!queue.length) return null;
    if (repeat === "one") return index;
    if (index + 1 < queue.length) return index + 1;
    return repeat === "all" ? 0 : null;
  };

  const scheduleNext = () => {
    const { queue, index, shuffle, settings } = get();
    const ni = nextIndex();
    const cur = queue[index];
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
      const ni = nextIndex();
      endSession("finished", get().context);
      if (ni !== null) {
        set({ index: ni });
        beginSession(get().queue[ni]);
      }
      scheduleNext();
      persist();
    } else if (e.type === "ended") {
      endSession("finished", get().context);
      set({ playing: false, positionMs: 0 });
      engine.pause();
    } else if (e.type === "loading") {
      set({ loading: e.trackId !== null });
    } else if (e.type === "error") {
      console.error("playback error", e.trackId, e.error);
      set({ loading: false });
      // skip unplayable tracks, but don't spin through a whole broken queue
      const { index, queue } = get();
      if (index + 1 < queue.length) setTimeout(() => get().playIndex(index + 1, "skipped"), 300);
    }
  });

  const persist = () => {
    const s = get();
    saveJSON(LS_KEY, {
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
    });
  };

  // position polling + listened-time accounting + periodic persistence
  let lastSave = 0;
  setInterval(() => {
    const pos = engine.position() * 1000;
    const playing = engine.playing;
    if (session && playing && engine.currentId() === session.trackId) {
      const d = pos - session.lastPos;
      if (d > 0 && d < 1500) session.listenedMs += d;
      session.lastPos = pos;
    }
    const st = get();
    if (engine.currentId()) set({ positionMs: pos, durationMs: engine.duration() * 1000, playing });
    else if (st.playing) set({ playing: false });
    if (Date.now() - lastSave > 3000) {
      lastSave = Date.now();
      persist();
    }
  }, 200);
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

    playContext(tracks, startIndex, ctx) {
      if (!tracks.length) return;
      const { shuffle, settings } = get();
      const start = tracks[Math.max(0, Math.min(startIndex, tracks.length - 1))];
      let queue = tracks;
      let index = startIndex;
      if (shuffle) {
        const rest = tracks.filter((t) => t !== start);
        queue = [start, ...shuffled(rest, settings.shuffleMode)];
        index = 0;
      }
      endSession("stopped", get().context);
      set({ original: tracks, queue, index, context: ctx });
      get().playIndex(index, "stopped");
    },

    playIndex(i, reason = "skipped") {
      const t = get().queue[i];
      if (!t) return;
      if (session) endSession(reason, get().context);
      set({ index: i, positionMs: 0, durationMs: t.duration_ms, playing: true });
      beginSession(t);
      engine.play(toEngine(t)).then(() => {
        if (get().queue[get().index]?.id === t.id) scheduleNext();
      });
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
        beginSession(t);
        set({ playing: true });
        engine.play(toEngine(t), get().positionMs / 1000).then(scheduleNext);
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
      const { index, queue, repeat } = get();
      if (index + 1 < queue.length) get().playIndex(index + 1, "skipped");
      else if (repeat !== "off" && queue.length) get().playIndex(0, "skipped");
    },
    prev() {
      const { index } = get();
      if (engine.position() > 3 || index === 0) get().seek(0);
      else get().playIndex(index - 1, "skipped");
    },
    seek(ms) {
      if (!engine.currentId()) {
        set({ positionMs: ms });
        return;
      }
      engine.seek(ms / 1000);
      if (session) session.lastPos = ms;
      set({ positionMs: ms });
    },
    seekBy(ms) {
      const cur = engine.currentId() ? engine.position() * 1000 : get().positionMs;
      get().seek(Math.max(0, Math.min(cur + ms, get().durationMs - 500)));
    },

    setShuffle(on) {
      const { queue, index, original, settings } = get();
      const cur = queue[index];
      if (on) {
        const rest = original.filter((t) => t.id !== cur?.id);
        const q = cur ? [cur, ...shuffled(rest, settings.shuffleMode)] : shuffled(rest, settings.shuffleMode);
        set({ shuffle: true, queue: q, index: 0 });
      } else {
        const i = cur ? original.findIndex((t) => t.id === cur.id) : 0;
        set({ shuffle: false, queue: original.length ? original : queue, index: Math.max(0, i) });
      }
      scheduleNext();
      persist();
    },
    cycleRepeat() {
      const r = get().repeat;
      get().setRepeat(r === "off" ? "all" : r === "all" ? "one" : "off");
    },
    setRepeat(r) {
      set({ repeat: r });
      scheduleNext();
      persist();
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
      const upd = (arr: Track[]) => arr.map((t) => (t.id === id ? { ...t, ...patch } : t));
      set({ queue: upd(get().queue), original: upd(get().original) });
    },
    updateSettings(p) {
      const s = { ...get().settings, ...p };
      set({ settings: s });
      engine.crossfadeSec = s.crossfadeSec;
      engine.normalize = s.normalize;
      engine.setEq(s.eqGains, s.eqEnabled);
      if ("crossfadeSec" in p) scheduleNext();
      persist();
    },
    restore(byId) {
      if (get().restored) return;
      const pick = (ids: string[] | undefined) => (ids ?? []).map((id) => byId.get(id)).filter(Boolean) as Track[];
      const queue = pick(saved?.queue);
      const original = pick(saved?.original);
      const index = Math.max(0, Math.min(saved?.index ?? 0, queue.length - 1));
      const cur = queue[index];
      set({ queue, original, index, restored: true, durationMs: cur?.duration_ms ?? 0 });
    },
  };
});

// ---- OS integration: MPRIS (Linux, via main process) and MediaSession ----------------------------
let lastNp = "";
setInterval(() => {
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
  }
}, 500);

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
