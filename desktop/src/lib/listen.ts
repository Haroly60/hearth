// «Слушать целиком» (owner 2026-12-05): an album that is not in the library is heard from the «Поток» cache.
// Core fetches a track when asked (/listen/prepare); we ask only for the one playing and the next two, so the
// album downloads as it is heard (~5 MB a track), and a skipped album costs almost nothing. Nothing joins the
// library unless ♥ / «+ в библиотеку».
import { brain, shared } from "../brain";
import { missingFileListeners, queueEndListeners, sessionListeners, usePlayer } from "../player/store";
import { api, coverUrl, type DzAlbum, type DzTrack, type ListenState, type ListenWhy } from "./api";
import type { Route } from "./nav";
import { useToast } from "./toast";

const AHEAD = 2; // tracks prepared beyond the one playing
const TICK_MS = 2000;

export interface Failed {
  title: string;
  artists: string[];
  cover: string | null;
  page: Route | null;
  reason: string | null;
  why: ListenWhy | null;
  album: Listenable;
  track: DzTrack;
  /** when it is searched again by itself (ms); null = it is not */
  retryAt: number | null;
  /** …and that search goes on right now */
  searching?: boolean;
}

interface Listen {
  album: Listenable | null;
  /** when it was turned on (ms) */
  askedAt: number;
  /** deezer ids in play order (from the track the user started at) */
  order: number[];
  /** how many of `order` are already in the player queue or skipped */
  done: number;
  state: Record<number, ListenState>;
  /** how many tracks went to the player (`done` also counts the ones stepped over) */
  handed: number;
  /** the queue ran out while the next track was still loading: it starts as soon as it is ready */
  waiting: boolean;
  /** nothing of what was turned on could be fetched: the bar and a card (ListenFailed) say so until the user goes on */
  failed: Failed | null;
  /** offered versions the user said no to («Пропустить») */
  skipped: number[];
  /** an offer nobody answered while the music plays: out of sight until the player really waits for it */
  folded: number | null;
  /** an offered version is being taken («Включить») */
  taking: number | null;
  /** the answer to an offer (ListenOffer): play this version / go on without the track */
  answer(id: number, yes: boolean): Promise<void>;
  /** «Искать снова»: this start does not wait for the pause after a search that found nothing */
  again: boolean;
  /** `libraryFirst`: what is in the library plays first, the rest is fetched meanwhile and follows */
  start(album: Listenable, from?: number, libraryFirst?: boolean, again?: boolean): void;
  stop(): void;
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** while the player has nothing to play yet, ask more often: a ready track starts ≤ 0.7 s later, not ≤ 2 s */
const TICK_WAIT_MS = 700;
let gen = 0; // a new start / stop ends the previous polling chain
function schedule(g: number) {
  const L = useListen.getState();
  if (!L.album || g !== gen) return;
  const idle = L.handed === 0 || L.waiting;
  timer = setTimeout(() => void tick().finally(() => schedule(g)), idle ? TICK_WAIT_MS : TICK_MS);
}
let busy = false;

/** one track from the search (owner 2026-12-07): an «album» of one; `albumId` = its real album, for «К альбому» */
export type Listenable = DzAlbum & {
  single?: boolean;
  albumId?: number | null;
  /** not from a catalog: a library track whose file is gone from the disk (its id, and its album's) */
  refetch?: { id: string; albumId: string | null };
};

export const ctxId = (a: Listenable) => (a.single ? `dzt:${a.deezer_id}` : `${a.source === "soundcloud" ? "sc" : (a.source ?? "dz")}:${a.deezer_id}`);

export const useListen = shared<Listen>("listen", (set) => ({
  album: null,
  askedAt: 0,
  order: [],
  done: 0,
  handed: 0,
  state: {},
  waiting: false,
  failed: null,
  skipped: [],
  folded: null,
  taking: null,
  again: false,
  async answer(id, yes) {
    if (useListen.getState().taking !== null) return;
    if (yes) {
      set({ taking: id });
      try {
        await api.listenAccept(id);
      } catch {
        useToast.getState().show({ text: "Эта версия уже недоступна, включи трек ещё раз" });
        set((L) => ({ skipped: [...L.skipped, id] }));
      } finally {
        set({ taking: null });
      }
    } else set((L) => ({ skipped: [...L.skipped, id] }));
    await tick();
  },
  start(album, from = 0, libraryFirst = false, again = false) {
    for (const t of album.tracks) forget(t.deezer_id); // asked for by hand: no «нашлась» later
    // a whole album in the queue (owner 2026-12-21: a long wait while part of it was here): the album's own order
    // within each part — the downloaded ones at once, the others after them
    const tracks = album.tracks.slice(from);
    const order = (libraryFirst ? [...tracks.filter((t) => t.in_library), ...tracks.filter((t) => !t.in_library)] : tracks).map((t) => t.deezer_id);
    set({ album, askedAt: Date.now(), order, done: 0, handed: 0, state: {}, waiting: false, failed: null, skipped: [], folded: null, taking: null, again });
    // what played before stops now (owner 2026-12-05, a tester: a track failed to load and the previous one
    // «came back» — it had been playing under «загружается…» all along)
    if (usePlayer.getState().playing) usePlayer.getState().pause();
    if (timer) clearTimeout(timer);
    timer = null;
    const g = ++gen;
    void tick().finally(() => schedule(g));
  },
  stop() {
    gen++;
    if (timer) clearTimeout(timer);
    timer = null;
    set({ album: null, order: [], done: 0, handed: 0, waiting: false });
  },
}));

/** Is the player still on this listening session? (the user may have started something else) */
function ours(): boolean {
  const { album } = useListen.getState();
  const c = usePlayer.getState().context;
  return !!album && c?.source === "listen" && c.id === ctxId(album);
}

async function tick() {
  if (busy) return;
  const L = useListen.getState();
  const { album, order } = L;
  if (!album) return;
  const p = usePlayer.getState();
  // started = something went to the player (a first track that was not found does not count: the next one plays)
  const started = L.handed > 0;
  if (started && !ours()) return L.stop(); // something else plays now
  if (L.done >= order.length) {
    if (!started) fail(album, order[0]);
    return L.stop(); // all handed to the player
  }
  // prepare only when the queue is short of tracks ahead
  const ahead = started ? p.queue.length - 1 - p.index : 0;
  if (ahead > AHEAD) return;
  const want = order.slice(L.done, L.done + AHEAD + 1);
  busy = true;
  const g = gen;
  try {
    const res = await api.listenPrepare(want, album.source, album.deezer_id, !started || L.waiting ? L.askedAt : undefined, album.refetch?.id, L.again);
    if (g !== gen) return; // something else was turned on while Core answered
    if (L.again) useListen.setState({ again: false }); // once: the next polls only ask how it goes
    const state = { ...useListen.getState().state };
    for (const r of res) state[r.deezer_id] = r;
    useListen.setState({ state });
    // hand over in album order: the next ready one; a track that cannot be found is stepped over
    let done = useListen.getState().done;
    let handed = useListen.getState().handed;
    for (const id of order.slice(done)) {
      const r = state[id];
      if (!r) break;
      if (r.status === "ready" && r.track) {
        const now = usePlayer.getState();
        if (album.refetch) now.replaceMissing(album.refetch.id, r.track); // the rest of the queue stays
        else if (handed === 0 || !ours())
          now.playContext([r.track], 0, { source: "listen", id: ctxId(album), name: album.single ? album.title : `${album.source === "shared" ? "От друга" : "Альбом"}: ${album.title}` });
        else {
          now.addToQueue([r.track]);
          if (useListen.getState().waiting) {
            useListen.setState({ waiting: false });
            usePlayer.getState().playIndex(usePlayer.getState().queue.length - 1);
          }
        }
        if (r.note) useToast.getState().show({ text: `«${r.track.title}»: оригинал не нашёлся, версия ${r.note}` });
        done++;
        handed++;
      } else if (r.status === "offer" && useListen.getState().skipped.includes(id)) {
        done++;
      } else if (r.status === "not_found" || r.status === "failed" || r.status === "rejected") {
        done++;
      } else break; // still loading: keep the order
    }
    useListen.setState({ done, handed });
    if (done >= order.length && handed === 0) {
      fail(album, order[0]);
      useListen.getState().stop();
    }
  } catch {
    /* Core busy / offline: next tick */
  } finally {
    busy = false;
  }
}

// something else turned on (owner 2026-12-05: «Поток» started while an album track was loading — the wave played,
// the bar kept showing «загружается…» of that track): the album session ends
brain(() => {
  usePlayer.subscribe((s, prev) => {
    const gone = useListen.getState().album?.refetch;
    if (gone && s.queue[s.index]?.id !== gone.id) return useListen.getState().stop(); // another track was chosen meanwhile
    if (s.context === prev.context) return;
    if (s.context?.source === "listen") {
      // back from a wave («Вернуть»): the album goes on loading where it was
      const L = parked;
      parked = null;
      if (L?.album && s.context.id === ctxId(L.album) && !useListen.getState().album) {
        useListen.setState(L);
        const g = ++gen;
        schedule(g);
      }
      return;
    }
    const L = useListen.getState();
    if (L.album) {
      const { album, askedAt, order, done, handed, state, skipped } = L;
      parked = s.context?.source === "wave" && handed > 0 ? { album, askedAt, order, done, handed, state, skipped } : null;
      L.stop();
    }
  });
});

let parked: Partial<Listen> | null = null;
function pageOf(a: Listenable): Route | null {
  if (a.refetch) return a.refetch.albumId ? { page: "album", id: a.refetch.albumId } : null;
  if (a.source === "shared") return { page: "shared", id: a.deezer_id };
  const id = a.single ? a.albumId : a.deezer_id;
  return id ? { page: "dzalbum", id, sc: a.source === "soundcloud" } : null;
}
const coverOf = (a: Listenable, t: DzTrack) => coverUrl(t.cover, 250) ?? a.cover_small ?? a.cover ?? null;

function fail(album: Listenable, id: number | undefined) {
  const L = useListen.getState();
  const t = album.tracks.find((x) => x.deezer_id === id);
  if (!t) return;
  if (album.refetch) {
    const why = L.state[t.deezer_id]?.reason;
    if (!L.skipped.length)
      useToast.getState().show({ text: `«${t.title}»: файла нет на этом компьютере, и найти его заново не удалось${why ? ` (${why.slice(0, 120)})` : ""}` });
    return usePlayer.getState().skipMissing(album.refetch.id);
  }
  if (L.skipped.length) return; // the user skipped it: nothing failed
  const st = L.state[t.deezer_id];
  useListen.setState({ failed: { title: t.title, artists: t.artists, cover: coverOf(album, t), page: pageOf(album), reason: st?.reason ?? null,
    why: st?.why ?? null, album, track: t, retryAt: later(album, t, st?.why?.later_s ?? null) } });
}

// The music goes on, or something else was turned on: the card has nothing to wait for. A search planned for later stays
brain(() => {
  usePlayer.subscribe((s, prev) => {
    if (useListen.getState().failed && s.playing && !prev.playing) useListen.setState({ failed: null });
  });
});

/** Not found because a source was silent: searched again when it may answer, and told when it is there (owner 2026-12-23). While
 * Hearth is open; three times, then no more. */
const TRIES = 3;
const plans = new Map<number, { timer: ReturnType<typeof setTimeout>; tries: number }>();
function forget(id: number) {
  const p = plans.get(id);
  if (p) clearTimeout(p.timer);
  plans.delete(id);
}
function later(album: Listenable, t: DzTrack, inS: number | null, tries = 0): number | null {
  forget(t.deezer_id);
  if (inS === null || tries >= TRIES || album.refetch) return null;
  const ms = (inS + 5) * 1000;
  plans.set(t.deezer_id, { tries, timer: setTimeout(() => void searchAgain(album, t, tries + 1), ms) });
  return Date.now() + ms;
}
async function searchAgain(album: Listenable, t: DzTrack, tries: number) {
  const id = t.deezer_id;
  const plan = plans.get(id);
  const step = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  if (plan && plans.get(id) === plan) useListen.setState((L) => (L.failed?.track.deezer_id === id ? { failed: { ...L.failed, searching: true } } : {}));
  for (let i = 0; i < 60 && plan && plans.get(id) === plan; i++) {
    const r = (await api.listenPrepare([id], album.source, album.deezer_id).catch(() => []))[0];
    if (plans.get(id) !== plan) return; // turned on by hand meanwhile
    if (r?.status === "ready" || r?.status === "offer") {
      forget(id);
      useListen.setState((L) => (L.failed?.track.deezer_id === id ? { failed: null } : {}));
      const from = album.tracks.findIndex((x) => x.deezer_id === id);
      return useToast.getState().show(
        { text: `«${t.title}»: ${r.status === "ready" ? "теперь есть" : "нашлась другая версия"}`, action: { label: "Включить", run: () => useListen.getState().start(album, Math.max(0, from)) } },
        20_000,
      );
    }
    if (r?.status === "not_found" || r?.status === "failed" || r?.status === "rejected") {
      const retryAt = later(album, t, r.why?.later_s ?? null, tries);
      return useListen.setState((L) => (L.failed?.track.deezer_id === id ? { failed: { ...L.failed, why: r.why ?? null, reason: r.reason, retryAt, searching: false } } : {}));
    }
    await step(5000);
  }
  if (plan && plans.get(id) === plan) forget(id);
}

/** What the card says: the reason in a person's words. */
export function whyText(f: Pick<Failed, "why" | "retryAt"> & Partial<Pick<Failed, "searching">>): string {
  const w = f.why;
  const silent = w?.silent ?? [];
  const parts: string[] = [];
  if (w?.drm_url) parts.push("На SoundCloud трек есть, но защищён от скачивания.");
  if (w?.yt) {
    parts.push(`${w.yt.there ? "На YouTube трек есть, но звук" : "YouTube сейчас не отдаёт звук"} ${w.yt.there ? "этому адресу он не отдаёт" : "этому адресу"}. Чаще всего так бывает с VPN: помогает другой сервер.`);
    const none = (w.asked ?? []).filter((x) => x !== "YouTube" && !silent.includes(x) && !(w.drm_url && x === "SoundCloud"));
    if (none.length) parts.push(`${none.join(", ")}: такой записи нет.`);
  } else if (silent.length) {
    parts.push(`${silent.join(" и ")} сейчас не ${silent.length > 1 ? "отвечают" : "отвечает"}.`);
    // and the others: «YouTube не отвечает» alone read as if nothing else had been looked at (owner 2026-12-25)
    const none = (w?.asked ?? []).filter((x) => !silent.includes(x) && !(w?.drm_url && x === "SoundCloud"));
    if (none.length) parts.push(`${none.join(", ")}: такой записи нет.`);
  }
  else if (w?.later_s != null) parts.push("Источники сейчас не отвечают.");
  else if (w?.broke) parts.push("Поиск сломался на полпути.");
  else if (!w?.drm_url) parts.push(w?.asked.length ? `Искал: ${w.asked.join(", ")}. Точно такой записи нет.` : "Точно такой записи не нашлось.");
  else parts.push("В других местах его нет.");
  if (f.searching) parts.push("Ищу ещё раз…");
  else if (f.retryAt) parts.push(`Поищу ещё раз в ${new Date(f.retryAt).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" })} и скажу, если найдётся.`);
  return parts.join(" ");
}

// how a cached album track ended: heard ones go first when the cache needs room, an early skip drops it
brain(() => {
  sessionListeners.add((e) => {
    if (e.ctx?.source !== "listen" || e.reason === "stopped") return;
    const t = usePlayer.getState().queue.find((q) => q.id === e.trackId);
    if (!t?.preview) return;
    const action = e.reason === "skipped" ? (e.listenedMs < 30_000 ? "skip" : "played") : "finish";
    void api.flowReact(t.id, action).catch(() => {});
  });
});

brain(() => {
  queueEndListeners.add((ctx) => {
    if (ctx?.source === "listen" && listening()) useListen.setState({ waiting: true });
  });
});

// ▶ on a library track whose file was deleted from the disk (owner 2026-12-20): Core brings the file back or finds the
// song again; meanwhile the bar shows it like any track that is still loading
brain(() => {
  missingFileListeners.add((t) => {
    useToast.getState().show({ text: `Файла «${t.title}» нет на этом компьютере, ищу его заново` });
    let h = 0; // the polls need a number of our own; below zero it is no catalog's
    for (const c of t.id) h = (h * 31 + c.charCodeAt(0)) | 0;
    const id = -Math.abs(h) - 1;
    useListen.getState().start({
      single: true, refetch: { id: t.id, albumId: t.album_id }, deezer_id: id, title: t.title, artist: t.artists[0] ?? "", artists: t.artists,
      cover: coverUrl(t.cover), cover_small: coverUrl(t.cover, 250), release_date: null, record_type: "single", nb_tracks: 1, explicit: t.explicit,
      genres: [], in_library_count: 1,
      tracks: [{ deezer_id: id, position: 1, title: t.title, artists: t.artists, duration_ms: t.duration_ms, explicit: t.explicit, preview: null,
                 track_id: t.id, in_library: true, track: t }],
    });
  });
});

/** An album is being heard and not all of it is in the queue yet (the wave must not take over at its end). */
export function listening(): boolean {
  const L = useListen.getState();
  return !!L.album && L.done < L.order.length;
}

/** The next track of the album has only a worse version: asked while the one before it still plays. */
export function useListenOffer() {
  const id = useListen((L) => (L.album ? L.order[L.done] : undefined));
  const offer = useListen((L) => (id !== undefined && !L.skipped.includes(id) && L.state[id]?.status === "offer" ? L.state[id].offer : undefined));
  const title = useListen((L) => L.album?.tracks.find((t) => t.deezer_id === id)?.title);
  const silent = useListen((L) => L.handed === 0 || L.waiting);
  const more = useListen((L) => L.done + 1 < L.order.length);
  const taking = useListen((L) => L.taking === id);
  const folded = useListen((L) => L.folded === id);
  return id !== undefined && offer && title && (silent || !folded) ? { id, offer, title, taking, silent, autoSkip: silent && more } : null;
}

/** What was turned on but is not downloaded yet: shown in the player bar with «загружается…» (owner 2026-12-05:
 * a single showed nothing for ~30 s). Null when the player already has something to show from this album. */
export function usePendingListen() {
  const album = useListen((L) => L.album);
  const done = useListen((L) => L.done);
  const total = useListen((L) => L.order.length);
  const waiting = useListen((L) => L.waiting);
  const id = useListen((L) => L.order[L.done]);
  const handed = useListen((L) => L.handed);
  const failed = useListen((L) => L.failed);
  const status = useListen((L) => (id !== undefined ? L.state[id]?.status : undefined));
  const stage = useListen((L) => (id !== undefined ? L.state[id]?.stage : undefined));
  const hurry = useListen((L) => (id !== undefined ? !!L.state[id]?.hurry : false));
  if (failed && !album) return { title: failed.title, artists: failed.artists, cover: failed.cover, page: failed.page, status: "failed" };
  if (!album || done >= total || (handed > 0 && !waiting)) return null;
  const t = album.tracks.find((x) => x.deezer_id === id);
  if (!t) return null;
  return {
    title: t.title,
    artists: t.artists,
    cover: coverOf(album, t),
    status: status ?? "queued",
    stage,
    hurry,
    deezerId: id,
    page: pageOf(album),
  };
}
