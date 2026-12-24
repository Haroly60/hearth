// Owner 2026-12-08: a track of «Новинки» turned on, then «Поток» — the track cut in when it was ready. And the slider.
import { beforeEach, describe, expect, it, vi } from "vitest";

type T = { id: string; title: string };
const t = (id: string): T => ({ id, title: id });
type Ctx = { source: string; id: string | null; name: string };
const subs = new Set<(s: typeof player, prev: typeof player) => void>();
const change = (p: Partial<typeof player>) => {
  const prev = { ...player };
  Object.assign(player, p);
  subs.forEach((f) => f(player, prev));
};
const player = {
  playing: false, queue: [] as T[], index: 0, context: null as Ctx | null, before: null,
  current: () => player.queue[player.index],
  pause: () => change({ playing: false }),
  play: () => change({ playing: true }),
  playContext: (queue: T[], index: number, context: Ctx) => change({ queue, index, context, playing: true }),
  addToQueue: (l: T[]) => change({ queue: [...player.queue, ...l] }),
  replaceUpcoming: (keep: (x: T) => boolean, l: T[]) =>
    change({ queue: [...player.queue.slice(0, player.index + 1), ...player.queue.slice(player.index + 1).filter(keep), ...l] }),
  playIndex: vi.fn(),
};
vi.mock("../player/store", () => ({
  usePlayer: Object.assign((f: (s: typeof player) => unknown) => f(player), { getState: () => player, subscribe: (f: never) => subs.add(f) }),
  sessionListeners: new Set(), queueEndListeners: new Set(),  missingFileListeners: new Set(),
}));
const later = <R,>() => {
  let ok!: (r: R) => void;
  return { p: new Promise<R>((r) => (ok = r)), ok: (r: R) => ok(r) };
};
const flowNext = vi.fn();
const listenPrepare = vi.fn();
vi.mock("./api", () => ({ coverUrl: () => null, api: { flowNext: async (b: unknown) => ({ tracks: await flowNext(b), novelty: null }), listenPrepare } }));
vi.useFakeTimers();
const { useFlow } = await import("./flow");
const { useListen } = await import("./listen");
const single = { deezer_id: 1, title: "N", source: "deezer", single: true, cover: null, cover_small: null, tracks: [{ deezer_id: 10, title: "n", artists: ["x"] }] } as never;
const ready = [{ deezer_id: 10, status: "ready", track: t("novelty"), track_id: "novelty", reason: null }];
const ids = () => player.queue.map((x) => x.id).join(" ");

describe("what was turned on last plays", () => {
  beforeEach(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
    useListen.getState().stop();
    Object.assign(player, { playing: false, queue: [], index: 0, context: null });
    flowNext.mockReset().mockResolvedValue([]);
    listenPrepare.mockReset();
  });

  it("«Поток» after a track that is still loading", async () => {
    const core = later<typeof ready>();
    listenPrepare.mockReturnValue(core.p);
    useListen.getState().start(single);
    flowNext.mockResolvedValueOnce(["a", "b", "c", "d"].map(t));
    await useFlow.getState().start();
    core.ok(ready);
    await vi.advanceTimersByTimeAsync(5000);
    expect(player.context!.source).toBe("wave");
    expect(player.queue[0].id).toBe("a");
  });

  it("a track turned on while the wave is being picked", async () => {
    await vi.advanceTimersByTimeAsync(5);
    const wave = later<T[]>();
    flowNext.mockReturnValueOnce(wave.p);
    const started = useFlow.getState().start();
    listenPrepare.mockResolvedValue(ready);
    useListen.getState().start(single);
    wave.ok(["a", "b", "c", "d"].map(t));
    await started;
    await vi.advanceTimersByTimeAsync(3000);
    expect(player.context!.source).toBe("listen");
    expect(useFlow.getState().loading).toBe(false);
  });
});

describe("the slider while the wave plays", () => {
  beforeEach(async () => {
    flowNext.mockReset().mockResolvedValue([]);
    await vi.advanceTimersByTimeAsync(10_000);
    Object.assign(player, { playing: false, queue: [], index: 0, context: null });
    flowNext.mockResolvedValueOnce(["a", "b", "c", "d", "e"].map(t));
    await useFlow.getState().start();
  });

  it("what is ahead is picked anew, the current track and what was queued by hand stay", async () => {
    player.addToQueue([t("mine")]);
    flowNext.mockResolvedValueOnce(["x", "y", "z"].map(t));
    useFlow.getState().setNovelty(0.5);
    useFlow.getState().setNovelty(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(ids()).toBe("a mine x y z");
    expect(flowNext).toHaveBeenLastCalledWith(expect.objectContaining({ novelty: 1 }));
  });

  it("a portion asked for before the slider moved does not come in", async () => {
    const old = later<T[]>();
    flowNext.mockReturnValueOnce(old.p);
    await vi.advanceTimersByTimeAsync(5000);
    change({ index: 2 }); // two left: the next portion is asked for
    expect(flowNext).toHaveBeenCalledTimes(2);
    flowNext.mockResolvedValueOnce(["x", "y", "z"].map(t));
    useFlow.getState().setNovelty(0);
    await vi.advanceTimersByTimeAsync(500);
    old.ok(["old1", "old2"].map(t));
    await vi.advanceTimersByTimeAsync(10);
    expect(ids()).toBe("a b c x y z");
  });

  it("the old queue stays when Core does not answer", async () => {
    flowNext.mockRejectedValueOnce(new TypeError("fetch"));
    useFlow.getState().setNovelty(0.2);
    await vi.advanceTimersByTimeAsync(500);
    expect(ids()).toBe("a b c d e");
  });
});
