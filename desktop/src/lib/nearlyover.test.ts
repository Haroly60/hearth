import { describe, expect, it, vi } from "vitest";

vi.mock("../player/store", () => ({
  usePlayer: { getState: () => ({}), subscribe: () => {} }, sessionListeners: new Set(), queueEndListeners: new Set(), missingFileListeners: new Set(),
}));
vi.mock("./api", () => ({ api: {} }));
const { nearlyOver } = await import("./flow");

describe("a wave asks for anything at all", () => {
  it("only when the last track is about to end", () => {
    const p = { queue: [1, 2], index: 1, positionMs: 100_000, durationMs: 120_000 };
    expect(nearlyOver(p)).toBe(true);
    expect(nearlyOver({ ...p, index: 0 })).toBe(false);
    expect(nearlyOver({ ...p, positionMs: 10_000 })).toBe(false);
  });
});
