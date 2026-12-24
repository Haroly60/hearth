import { beforeEach, describe, expect, it, vi } from "vitest";

type S = { context: { source: string; id: null } | null; queue: { id: string; title: string }[]; index: number };
const ctx = { source: "wave", id: null };
const st: S & Record<string, unknown> = {
  context: ctx, queue: [], index: 0,
  current: () => st.queue[st.index],
  addToQueue: (l: S["queue"]) => void (st.queue = [...st.queue, ...l]),
  next: vi.fn(() => void st.index++),
};
const ends = new Set<(c: unknown, l: unknown) => void>();
vi.mock("../player/store", () => ({ usePlayer: { getState: () => st, subscribe: () => {} }, missingFileListeners: new Set(), sessionListeners: new Set(), queueEndListeners: ends }));
const flowNext = vi.fn();
vi.mock("./api", () => ({ api: { flowNext: async (b: unknown) => ({ tracks: await flowNext(b), novelty: needed }) } }));
let needed: number | null = null;
const { useFlow } = await import("./flow");
const { noteText } = await import("./flownote");
const { useToast } = await import("./toast");
const t = (id: string) => ({ id, title: id });
const end = () => ends.forEach((l) => l(st.context, st.queue[st.index]));
const idle = () => vi.waitFor(() => expect(useFlow.getState().waitingNext || useFlow.getState().loading).toBe(false));

describe("nobody has to guess whether the wave hangs", () => {
  beforeEach(() => {
    Object.assign(st, { context: ctx, queue: [t("a")], index: 0 });
    useToast.getState().hide();
  });
  it("the queue ended before the next portion: waits for it and plays on", async () => {
    flowNext.mockResolvedValueOnce([t("b")]);
    end();
    expect(useFlow.getState().waitingNext).toBe(true);
    await idle();
    expect(st.index).toBe(1);
  });
  it("a failure is said, «Повторить» plays on", async () => {
    flowNext.mockRejectedValueOnce(new TypeError("fetch"));
    end();
    await idle();
    expect(useToast.getState().toast!.text).toContain("Hearth не отвечает");
    flowNext.mockResolvedValueOnce([t("b")]);
    useToast.getState().toast!.action!.run();
    await idle();
    expect(st.index).toBe(1);
  });
  it("a wave that did not start says so", async () => {
    flowNext.mockRejectedValueOnce(new Error("500"));
    await useFlow.getState().start();
    expect(useFlow.getState().loading).toBe(false);
    expect(useToast.getState().toast!.action!.label).toBe("Повторить");
  });
  it("the slider is moved in sight for the wave that needs it, and by hand it goes back and stays", async () => {
    const { slideBack } = await import("./flow");
    const seed = { kind: "artist" as const, name: "Bleood" };
    const at = () => [useFlow.getState().novelty, useFlow.getState().moved, useFlow.getState().held];
    st.playContext = () => {};
    needed = 0.8;
    flowNext.mockResolvedValueOnce([t("b")]);
    await useFlow.getState().start(seed);
    expect(at()).toEqual([0.3, 0.8, false]); // the user's own is not overwritten
    expect(useFlow.getState().movedAt).toBeGreaterThan(0);
    expect(useToast.getState().toast?.text ?? "").not.toContain("ползунок"); // nothing over the player
    flowNext.mockResolvedValue([t("c")]);
    slideBack();
    expect(at()).toEqual([0.3, null, true]);
    end();
    await idle();
    expect(flowNext).toHaveBeenLastCalledWith(expect.objectContaining({ novelty: 0.3, held: true }));
    expect(at()).toEqual([0.3, null, true]);
    await useFlow.getState().start(null); // another wave: from the user's own again
    needed = null;
    expect(useFlow.getState().held).toBe(false);
  });
  it("«Поток по треку → сейчас» by the track that is on: another one plays, not the same on and on", async () => {
    const { waveFrom } = await import("./flow");
    const played: string[][] = [];
    Object.assign(st, { queue: [t("a")], index: 0, playContext: (l: { id: string }[]) => void played.push(l.map((x) => x.id)) });
    flowNext.mockReset().mockResolvedValueOnce([t("b"), t("c")]);
    await waveFrom(t("a") as never);
    expect(flowNext.mock.calls[0][0]).toMatchObject({ exclude: ["a"], seed: { kind: "track", id: "a" } });
    expect(played).toEqual([["b", "c"]]);
  });
  it("the words", () => {
    expect(noteText(0, false)).toBeNull();
    expect(noteText(1, false, [34, 80])).toContain("34 из 80");
  });
});
