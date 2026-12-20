import { beforeEach, describe, expect, it, vi } from "vitest";

// owner 2026-12-10: loud tracks in «Спокойное». The player restored «Поток: спокойное» after a restart, the wave
// forgot its seed and refilled from the whole library.
const st: Record<string, unknown> = { context: null, queue: [], index: 0 };
vi.mock("../player/store", () => ({ usePlayer: { getState: () => st, subscribe: () => {} }, sessionListeners: new Set(), missingFileListeners: new Set(), queueEndListeners: new Set() }));
vi.mock("./api", () => ({ api: { flowNext: vi.fn() } }));
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
const calm = { kind: "mood", mood: "calm", name: "спокойное" };

async function boot(ctxId: string | null, seed: unknown) {
  vi.resetModules();
  localStorage.setItem("hearth.flow", JSON.stringify({ novelty: 0.3, autoWave: true, seed }));
  st.context = { source: "wave", id: ctxId, name: "Поток" };
  return (await import("./flow")).useFlow;
}

describe("the wave keeps its seed over a restart", () => {
  beforeEach(() => mem.clear());
  it("the restored queue is that wave: the seed comes back", async () => {
    expect((await boot("mood:calm", calm)).getState().seed).toEqual(calm);
  });
  it("another queue: no seed", async () => {
    expect((await boot("mood:energetic", calm)).getState().seed).toBeNull();
    expect((await boot(null, calm)).getState().seed).toBeNull();
  });
  it("a new seed is saved", async () => {
    const f = await boot(null, null);
    f.setState({ seed: calm as never });
    expect(JSON.parse(localStorage.getItem("hearth.flow")!).seed).toEqual(calm);
  });
});
