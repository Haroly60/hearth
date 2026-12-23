import { describe, expect, it, vi } from "vitest";

vi.mock("../player/store", () => ({
  usePlayer: { getState: () => ({}), subscribe: () => {} }, sessionListeners: new Set(), queueEndListeners: new Set(),  missingFileListeners: new Set(),
}));
vi.mock("./api", () => ({ api: {} }));
const { pickStart, turnNow } = await import("./flow");
const t = (id: string, liked = 0, preview = false) => ({ id, liked, preview }) as never;

describe("where a wave starts", () => {
  it("a random track is the library's own and not disliked", () => {
    const list = [t("cache", 1, true), t("no", -1), t("yes")];
    for (const r of [0, 0.5, 0.99]) expect(pickStart("random", list, [], () => r)?.id).toBe("yes");
    expect(pickStart("random", [], [])).toBeNull();
  });
  it("«давно не слушал»: loved ones not heard for the longest", () => {
    const list = Array.from({ length: 60 }, (_, i) => t(`l${i}`, 1));
    const stats = list.map((x: { id: string }, i) => ({ id: x.id, plays: 3, last: 1000 + i }));
    expect(Number(pickStart("forgotten", list, stats, () => 0.999)!.id.slice(1))).toBeLessThan(12);
    expect(pickStart("forgotten", [t("never liked"), t("loved", 1)], [], () => 0)?.id).toBe("loved");
  });
});

describe("the queue is picked anew after skips", () => {
  const f = (s: string) => turnNow([...s].map((c) => ({ event: c === "s" ? "skip" : "finish" })));
  it("at the second in a row, then at every second one", () => {
    expect(["", "s", "fs", "sfs", "ssf", "sss"].some(f)).toBe(false);
    expect(["ss", "fss", "ssss"].every(f)).toBe(true);
    expect(turnNow([{ event: "skip" }, { event: "finish" }, { event: "skip" }], true)).toBe(true);
  });
});
