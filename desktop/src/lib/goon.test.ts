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
vi.mock("./api", () => ({ api: { flowNext } }));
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
  it("the words", () => {
    expect(noteText(0, false)).toBeNull();
    expect(noteText(1, false, [34, 80])).toContain("34 из 80");
  });
});
