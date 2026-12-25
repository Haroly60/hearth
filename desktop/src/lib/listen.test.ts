// A tester (2026-12-05): the track turned on failed to load and the player «went back» to the one before it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const player = {
  playing: true,
  queue: [{ id: "old" }] as { id: string }[],
  index: 0,
  context: { source: "library", id: null, name: "x" } as { source: string; id: string | null; name: string } | null,
  pause: vi.fn(() => (player.playing = false)),
  playContext: vi.fn((tracks: { id: string }[], _i: number, ctx: typeof player.context) => {
    player.queue = tracks;
    player.index = 0;
    player.context = ctx;
    player.playing = true;
  }),
  addToQueue: vi.fn((tracks: { id: string }[]) => (player.queue = [...player.queue, ...tracks])),
  playIndex: vi.fn(),
  replaceMissing: vi.fn(),
  skipMissing: vi.fn(),
};
const missing = vi.hoisted(() => new Set<(t: unknown) => void>());
const subs: ((s: typeof player, prev: typeof player) => void)[] = [];
vi.mock("../player/store", () => ({
  usePlayer: { getState: () => player, subscribe: (f: (s: typeof player, prev: typeof player) => void) => subs.push(f) },
  sessionListeners: new Set(),
  missingFileListeners: missing,
  queueEndListeners: new Set(),
}));
const answers: Record<number, { status: string; track?: { id: string }; why?: unknown }> = {};
vi.mock("./api", () => ({
  coverUrl: () => null,
  api: {
    listenPrepare: async (ids: number[]) =>
      ids.map((id) => ({ deezer_id: id, track_id: answers[id]?.track?.id ?? null, status: answers[id]?.status ?? "queued", reason: null, why: answers[id]?.why, track: answers[id]?.track ?? null })),
    flowReact: async () => ({}),
    listenAccept: async (id: number) => {
      answers[id] = { status: "ready", track: { id: `alt${id}` } };
      return { ok: true };
    },
  },
}));
vi.useFakeTimers();
const { useListen, whyText } = await import("./listen");
const { useToast } = await import("./toast");

const album = (n: number) =>
  ({ deezer_id: 1, title: "A", source: "deezer", cover: null, cover_small: null,
     tracks: Array.from({ length: n }, (_, i) => ({ deezer_id: 10 + i, title: `t${i}`, artists: ["x"] })) }) as never;
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("«Слушать целиком» when a track cannot be fetched", () => {
  beforeEach(() => {
    useListen.getState().stop();
    useListen.setState({ failed: null });
    player.playing = true;
    player.queue = [{ id: "old" }];
    player.context = { source: "library", id: null, name: "x" };
    vi.clearAllMocks();
    for (const k of Object.keys(answers)) delete answers[Number(k)];
  });

  it("stops what played before and goes on to the next track", async () => {
    answers[10] = { status: "not_found" };
    answers[11] = { status: "ready", track: { id: "t1" } };
    useListen.getState().start(album(3));
    expect(player.pause).toHaveBeenCalled();
    await flush();
    expect(player.playContext).toHaveBeenCalledOnce();
    expect(player.queue[0].id).toBe("t1");
    expect(useListen.getState().album).not.toBeNull(); // the album goes on
  });

  it("goes on when the first one failed while the next was still loading", async () => {
    answers[10] = { status: "not_found" };
    useListen.getState().start(album(3));
    await flush();
    answers[11] = { status: "ready", track: { id: "t1" } };
    vi.advanceTimersByTime(2000); // next poll
    await flush();
    expect(player.queue[0].id).toBe("t1");
    expect(player.context?.source).toBe("listen");
  });

  it("says so when nothing could be fetched, instead of showing the old track", async () => {
    answers[10] = { status: "failed" };
    useListen.getState().start(album(1));
    await flush();
    expect(player.playContext).not.toHaveBeenCalled();
    expect(useListen.getState().failed?.title).toBe("t0");
    vi.advanceTimersByTime(60_000); // the player is silent: it stays (owner 2026-12-23)
    expect(useListen.getState().failed).not.toBeNull();
    for (const f of subs) f({ ...player, playing: true }, { ...player, playing: false }); // music again
    expect(useListen.getState().failed).toBeNull();
  });

  it("searches again when a silent source may answer, and tells when it is there", async () => {
    answers[10] = { status: "not_found", why: { drm_url: null, later_s: 600, silent: ["YouTube"], asked: ["YouTube"], broke: false } };
    useListen.getState().start(album(1));
    await flush();
    const f = useListen.getState().failed!;
    expect(f.retryAt).not.toBeNull();
    expect(whyText(f)).toMatch(/^YouTube сейчас не отвечает\. Поищу ещё раз в \d\d:\d\d/);
    answers[10] = { status: "ready", track: { id: "t0" } };
    vi.advanceTimersByTime(606_000);
    await flush();
    expect(useListen.getState().failed).toBeNull();
    expect(player.playContext).not.toHaveBeenCalled(); // told, not started
    expect(useToast.getState().toast?.text).toContain("теперь есть");
  });

  it("YouTube has the song and does not give it to this address: said so, with the way out", () => {
    const why = { drm_url: null, later_s: 600, silent: [], asked: ["YouTube", "SoundCloud"], broke: false };
    expect(whyText({ why: { ...why, yt: { url: "u", there: true } }, retryAt: null })).toBe(
      "На YouTube трек есть, но звук этому адресу он не отдаёт. Чаще всего так бывает с VPN: помогает другой сервер. SoundCloud: такой записи нет.",
    );
    expect(whyText({ why: { ...why, asked: ["YouTube"], yt: { url: "u", there: false } }, retryAt: null })).toMatch(/^YouTube сейчас не отдаёт звук этому адресу\. /);
  });

  it("does not promise a new search when every source answered", async () => {
    answers[10] = { status: "not_found", why: { drm_url: "https://soundcloud.com/x/y", later_s: null, silent: [], asked: ["YouTube", "SoundCloud"], broke: false } };
    useListen.getState().start(album(1));
    await flush();
    const f = useListen.getState().failed!;
    expect(f.retryAt).toBeNull();
    expect(whyText(f)).toBe("На SoundCloud трек есть, но защищён от скачивания. В других местах его нет.");
  });

  it("waits for the answer to an offered version, then plays it", async () => {
    answers[10] = { status: "offer" };
    answers[11] = { status: "ready", track: { id: "t1" } };
    useListen.getState().start(album(2));
    await flush();
    expect(player.playContext).not.toHaveBeenCalled();
    await useListen.getState().answer(10, true);
    expect(player.queue.map((t) => t.id)).toEqual(["alt10", "t1"]);
  });

  it("goes on without an offered version that was turned down", async () => {
    answers[10] = { status: "offer" };
    answers[11] = { status: "ready", track: { id: "t1" } };
    useListen.getState().start(album(2));
    await flush();
    await useListen.getState().answer(10, false);
    expect(player.queue.map((t) => t.id)).toEqual(["t1"]);
    expect(useListen.getState().failed).toBeNull();
  });

  it("ends when something else is turned on while its track loads", async () => {
    useListen.getState().start(album(2));
    await flush();
    const prev = { ...player };
    player.context = { source: "wave", id: null, name: "Поток" };
    for (const f of subs) f(player, prev);
    expect(useListen.getState().album).toBeNull();
  });
});

describe("a library track whose file was deleted from the disk", () => {
  const gone = { id: "lib1", title: "На грязном (Диана)", artists: ["Платина"], album_id: "al", cover: null, duration_ms: 126_000, explicit: true };
  const idOf = () => useListen.getState().order[0];
  beforeEach(() => {
    useListen.getState().stop();
    useListen.setState({ failed: null });
    player.queue = [gone, { id: "next" }];
    player.index = 0;
    vi.clearAllMocks();
    for (const k of Object.keys(answers)) delete answers[Number(k)];
  });

  it("is searched for and takes its place in the same queue", async () => {
    for (const l of missing) l(gone);
    await flush();
    expect(player.replaceMissing).not.toHaveBeenCalled(); // still searching
    answers[idOf()] = { status: "ready", track: { id: "lib1" } };
    vi.advanceTimersByTime(2000);
    await flush();
    expect(player.replaceMissing).toHaveBeenCalledWith("lib1", { id: "lib1" });
    expect(player.playContext).not.toHaveBeenCalled();
  });

  it("is stepped over when it is nowhere", async () => {
    for (const l of missing) l(gone);
    await flush();
    answers[idOf()] = { status: "not_found" };
    vi.advanceTimersByTime(2000);
    await flush();
    vi.advanceTimersByTime(2000);
    await flush();
    expect(player.skipMissing).toHaveBeenCalledWith("lib1");
  });

  it("does not come on over a track chosen meanwhile", async () => {
    for (const l of missing) l(gone);
    await flush();
    const prev = { ...player };
    player.index = 1;
    for (const f of subs) f(player, prev);
    expect(useListen.getState().album).toBeNull();
  });
});
