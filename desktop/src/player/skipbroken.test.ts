// The stall from the Windows report: the next track's file is missing (404), the preload fails, and playback
// must go on to the track after it instead of stopping at the end of the current one.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Ev = { type: string; trackId?: string | null; error?: Error };
const fake = vi.hoisted(() => {
  const listeners = new Set<(e: Ev) => void>();
  return {
    listeners,
    emit: (e: Ev) => listeners.forEach((l) => l(e)),
    setNext: vi.fn(async (_t: unknown, _g?: boolean) => {}),
    play: vi.fn(async (_t: unknown, _o?: number) => {}),
  };
});

vi.mock("./engine", () => ({
  engine: {
    on: (fn: (e: Ev) => void) => (fake.listeners.add(fn), () => fake.listeners.delete(fn)),
    setNext: fake.setNext,
    play: fake.play,
    pause: async () => {},
    resume: async () => {},
    stop: () => {},
    seek: () => {},
    setVolume: () => {},
    setEq: () => {},
    position: () => 0,
    duration: () => 0,
    currentId: () => null,
    playing: false,
    crossfadeSec: 2,
    normalize: true,
  },
}));

const mem = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
});
vi.stubGlobal("window", { addEventListener: () => {}, hearth: undefined });

const { usePlayer } = await import("./store");

const track = (id: string) =>
  ({ id, title: id, artists: ["a"], album_id: null, duration_ms: 180_000, liked: 0, replaygain: null, cover: null }) as never;

describe("an unplayable next track", () => {
  beforeEach(() => {
    fake.setNext.mockClear();
    usePlayer.setState({ queue: ["a", "b", "c", "d"].map(track), original: [], index: 0, shuffle: false, repeat: "off" });
  });

  it("is stepped over before the current track ends, and the advance lands on the right index", async () => {
    usePlayer.getState().playIndex(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(fake.setNext.mock.calls.at(-1)?.[0]).toMatchObject({ id: "b" });

    fake.emit({ type: "nextError", trackId: "b", error: new Error("HTTP 404") });
    expect(fake.setNext.mock.calls.at(-1)?.[0]).toMatchObject({ id: "c" });

    fake.emit({ type: "advance", trackId: "c" });
    expect(usePlayer.getState().index).toBe(2);
    expect(fake.setNext.mock.calls.at(-1)?.[0]).toMatchObject({ id: "d" });
  });

  it("at the end of the queue leaves nothing scheduled (the queue really ends)", () => {
    usePlayer.setState({ index: 2 });
    fake.emit({ type: "nextError", trackId: "d", error: new Error("HTTP 404") });
    expect(fake.setNext.mock.calls.at(-1)?.[0]).toBeNull();
  });

  it("«next» steps over a track that already failed", () => {
    usePlayer.setState({ index: 0 });
    fake.emit({ type: "nextError", trackId: "b", error: new Error("HTTP 404") });
    fake.play.mockClear();
    usePlayer.getState().next();
    expect(fake.play.mock.calls[0]?.[0]).toMatchObject({ id: "c" });
  });
});

describe("the advance shows the track the engine really started", () => {
  it("even when the queue changed after the next one was preloaded", async () => {
    usePlayer.setState({ queue: ["p", "q", "r", "s"].map(track), original: [], index: 0, shuffle: false, repeat: "off" });
    usePlayer.getState().playIndex(0);
    await Promise.resolve();
    await Promise.resolve();
    // «r» got preloaded; then the queue was rebuilt without telling the engine (r moved to the end)
    usePlayer.setState({ queue: ["p", "q", "s", "r"].map(track) });
    fake.emit({ type: "advance", trackId: "r" });
    expect(usePlayer.getState().queue[usePlayer.getState().index].id).toBe("r");
  });
});
