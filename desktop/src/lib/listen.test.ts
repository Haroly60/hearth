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
};
const subs: ((s: typeof player, prev: typeof player) => void)[] = [];
vi.mock("../player/store", () => ({
  usePlayer: { getState: () => player, subscribe: (f: (s: typeof player, prev: typeof player) => void) => subs.push(f) },
  sessionListeners: new Set(),
  queueEndListeners: new Set(),
}));
const answers: Record<number, { status: string; track?: { id: string } }> = {};
vi.mock("./api", () => ({
  coverUrl: () => null,
  api: {
    listenPrepare: async (ids: number[]) =>
      ids.map((id) => ({ deezer_id: id, track_id: answers[id]?.track?.id ?? null, status: answers[id]?.status ?? "queued", reason: null, track: answers[id]?.track ?? null })),
    flowReact: async () => ({}),
    listenAccept: async (id: number) => {
      answers[id] = { status: "ready", track: { id: `alt${id}` } };
      return { ok: true };
    },
  },
}));
vi.useFakeTimers();
const { useListen } = await import("./listen");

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
    vi.advanceTimersByTime(9000);
    expect(useListen.getState().failed).toBeNull();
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
