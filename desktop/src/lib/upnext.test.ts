import { beforeEach, expect, it, vi } from "vitest";
import { create } from "zustand";

const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
type T = { id: string; title: string };
const t = (id: string) => ({ id, title: id }) as never;
interface P { context: { source: string; id: string | null } | null; queue: T[]; index: number; playing: boolean; repeat: string; before: unknown; [k: string]: unknown }
const usePlayer = create<P>((set, get) => ({
  context: { source: "album", id: "x" }, queue: [], index: 0, playing: true, repeat: "off", before: null,
  current: () => get().queue[get().index],
  setRepeat: (repeat: string) => set({ repeat }),
  continueWith: (l: T[], context: P["context"]) => set((s) => ({ queue: [s.queue[s.index], ...l], index: 0, context })),
  playContext: (queue: T[], index: number, context: P["context"]) => set({ queue, index, context, playing: true }),
  addToQueue: (l: T[]) => set((s) => ({ queue: [...s.queue, ...l] })),
  replaceUpcoming: (keep: (x: T) => boolean, l: T[]) => set((s) => ({ queue: [...s.queue.slice(0, s.index + 1), ...s.queue.slice(s.index + 1).filter(keep), ...l] })),
  next: () => set((s) => ({ index: s.index + 1 })),
}));
const ends = new Set<(c: unknown, l: unknown) => void>();
vi.mock("../player/store", () => ({ usePlayer, missingFileListeners: new Set(), sessionListeners: new Set(), queueEndListeners: ends }));
const flowNext = vi.fn();
const dzAlbum = vi.fn();
const listenPrepare = vi.fn(async () => []);
vi.mock("./api", () => ({ api: { flowNext: async (b: unknown) => ({ tracks: await flowNext(b), novelty: null }), dzAlbum, listenPrepare } }));
const { playAfterThis, queueNext, toQueueEnd, useFlow } = await import("./flow");
const { useListen } = await import("./listen");
const { useUpNext } = await import("./upnext");
const { useToast } = await import("./toast");

const wave = (name: string) => ({ kind: "wave" as const, seed: { kind: "artist" as const, name } });
const release = { kind: "release" as const, id: 5, sc: false, title: "R", artist: "A", cover: null };
const ids = () => usePlayer.getState().queue.map((x) => x.id);
const items = () => useUpNext.getState().items;

beforeEach(() => {
  flowNext.mockReset();
  useFlow.setState({ loading: false, seed: null });
  usePlayer.setState({ context: { source: "album", id: String(Math.random()) }, queue: [t("a"), t("b")], index: 0, playing: true, repeat: "off" });
  useUpNext.getState().clear();
});

it("a wave put after the queue joins it on its last track, the music does not stop", async () => {
  flowNext.mockResolvedValue([t("w1"), t("w2"), t("w3"), t("w4")]);
  queueNext(wave("X"));
  expect(ids()).toEqual(["a", "b"]);
  expect(flowNext).not.toHaveBeenCalled();
  usePlayer.setState({ index: 1 });
  await vi.waitFor(() => expect(ids()).toEqual(["b", "w1", "w2", "w3", "w4"]));
  expect(usePlayer.getState().context).toMatchObject({ source: "wave", id: "artist:X" });
  expect(items()).toEqual([]);
});

it("a wave is the last one and there is one; «Отменить» brings the former back, the repeat too", () => {
  usePlayer.setState({ repeat: "all" });
  queueNext(wave("X"));
  expect(usePlayer.getState().repeat).toBe("off");
  useToast.getState().toast!.action!.run();
  expect(usePlayer.getState().repeat).toBe("all");
  queueNext(wave("X"));
  queueNext(release);
  queueNext(wave("Y"));
  expect(items()).toEqual([release, wave("Y")]);
  useToast.getState().toast!.action!.run();
  expect(items()).toEqual([release, wave("X")]);
  expect(JSON.parse(mem.get("hearth.upnext")!)).toHaveLength(2);
});

it("a release starts when the queue is over, what stands after it stays; another choice drops the rest", async () => {
  dzAlbum.mockResolvedValue({ deezer_id: 5, title: "R", tracks: [{ deezer_id: 1 }] });
  const start = vi.spyOn(useListen.getState(), "start").mockImplementation(() => {});
  queueNext(release);
  queueNext(wave("X"));
  usePlayer.setState({ index: 1 });
  expect(start).not.toHaveBeenCalled();
  ends.forEach((l) => l(usePlayer.getState().context, t("b")));
  await vi.waitFor(() => expect(start).toHaveBeenCalled());
  usePlayer.setState({ context: { source: "listen", id: "dz:5" }, queue: [t("r1"), t("r2")], index: 0 });
  expect(items()).toEqual([wave("X")]);
  usePlayer.setState({ context: { source: "album", id: "other" } });
  expect(items()).toEqual([]);
});

it("a release right after the current track: the rest of the queue waits and goes on", async () => {
  dzAlbum.mockResolvedValue({ deezer_id: 5, title: "R", tracks: [{ deezer_id: 1 }] });
  const start = vi.spyOn(useListen.getState(), "start").mockImplementation(() => {});
  start.mockClear();
  const ctx = usePlayer.getState().context;
  playAfterThis(release);
  expect(ids()).toEqual(["a"]);
  useToast.getState().toast!.action!.run();
  expect(ids()).toEqual(["a", "b"]);
  expect(items()).toEqual([]);

  playAfterThis(release);
  queueNext(wave("X"));
  toQueueEnd([t("c")]);
  expect(items().map((x) => x.kind)).toEqual(["release", "list", "wave"]);
  ends.forEach((l) => l(ctx, t("a")));
  await vi.waitFor(() => expect(start).toHaveBeenCalled());
  usePlayer.setState({ context: { source: "listen", id: "dz:5" }, queue: [t("r1")], index: 0 });
  ends.forEach((l) => l(usePlayer.getState().context, t("r1")));
  expect(ids()).toEqual(["b", "c"]);
  expect(usePlayer.getState().context).toEqual(ctx);
  expect(items()).toEqual([wave("X")]);
});

it("a release right after this one, removed by hand: the queue is whole again", () => {
  playAfterThis(release);
  useUpNext.getState().remove(items()[0]);
  usePlayer.setState({}); // any tick of the player
  expect(ids()).toEqual(["a", "b"]);
  expect(items()).toEqual([]);
});

it("an artist who is not in the library: waits for the first track and says so; «Отменить» leaves all as it was", async () => {
  vi.useFakeTimers();
  flowNext.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([t("n1")]).mockResolvedValue([]);
  void useFlow.getState().start({ kind: "artist", name: "New" });
  await vi.advanceTimersByTimeAsync(100);
  expect(useToast.getState().toast!.text).toContain("Ищу треки «New»");
  await vi.advanceTimersByTimeAsync(6000);
  expect(ids()).toEqual(["n1"]);

  flowNext.mockResolvedValue([]);
  void useFlow.getState().start({ kind: "artist", name: "Other" });
  await vi.advanceTimersByTimeAsync(100);
  useToast.getState().toast!.action!.run();
  await vi.advanceTimersByTimeAsync(3000);
  expect(ids()).toEqual(["n1"]);
  expect(useFlow.getState().seed).toMatchObject({ name: "New" });
  vi.useRealTimers();
});
