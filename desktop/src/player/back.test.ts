// Owner 2026-12-07: a track from the search, «Поток» pressed by accident — no way back; ⏮ / ⏭ / the seek bar did nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const s = { id: null as string | null, pos: 0, hold: null as null | Promise<void> };
  return {
    s,
    play: vi.fn(async (t: { id: string }, o = 0) => {
      if (s.hold) await s.hold;
      s.id = t.id;
      s.pos = o;
    }),
    seek: vi.fn((x: number) => (s.pos = x)),
  };
});
vi.mock("./engine", () => ({
  engine: {
    on: () => () => {}, setNext: async () => {}, play: fake.play, seek: fake.seek, pause: async () => {}, resume: async () => {}, stop: () => {},
    setVolume: () => {}, setEq: () => {}, position: () => fake.s.pos, duration: () => 180, currentId: () => fake.s.id, playing: false,
  },
}));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal("window", { addEventListener: () => {}, hearth: undefined });
const { queueEndListeners, usePlayer } = await import("./store");

const tr = (id: string) => ({ id, title: id, artists: ["a"], album_id: null, duration_ms: 180_000, liked: 0, replaygain: null, cover: null }) as never;
const search = { source: "search" as const, id: null, name: "Поиск" };
const wave = { source: "wave" as const, id: null, name: "Поток" };
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const ids = () => usePlayer.getState().queue.map((t) => t.id);

describe("the way back from a wave", () => {
  beforeEach(async () => {
    fake.s.hold = null;
    usePlayer.setState({ shuffle: false, repeat: "off", before: null });
    usePlayer.getState().playContext([tr("x"), tr("y")], 0, search);
    await flush();
    usePlayer.setState({ positionMs: 61_000 });
    fake.play.mockClear();
    fake.seek.mockClear();
  });

  it("⏮ at the start of the wave returns to the track at its second", async () => {
    usePlayer.getState().playContext([tr("w1"), tr("w2")], 0, wave);
    await flush();
    usePlayer.getState().prev();
    await flush();
    expect(ids()).toEqual(["x", "y"]);
    expect(usePlayer.getState().context).toEqual(search);
    expect(fake.play).toHaveBeenLastCalledWith(expect.objectContaining({ id: "x" }), 61);
  });

  it("a wave after the current track does not interrupt it, nor does taking it back", () => {
    usePlayer.getState().continueWith([tr("w1")], wave);
    expect(ids()).toEqual(["x", "w1"]);
    expect(usePlayer.getState().back()).toBe(true);
    expect(ids()).toEqual(["x", "y"]);
    expect(fake.play).not.toHaveBeenCalled();
    expect(usePlayer.getState().back()).toBe(false);
  });

  it("another album forgets the way back", () => {
    usePlayer.getState().playContext([tr("w1")], 0, wave);
    usePlayer.getState().playContext([tr("z")], 0, search);
    expect(usePlayer.getState().before).toBeNull();
  });

  it("⏭ on the last track does what its end would do", () => {
    const end = vi.fn();
    queueEndListeners.add(end);
    usePlayer.getState().playContext([tr("x")], 0, search);
    usePlayer.setState({ loading: false });
    usePlayer.getState().next();
    expect(end).toHaveBeenCalledOnce();
    queueEndListeners.delete(end);
  });

  it("a seek made while the track is decoding is not lost and does not move the old one", async () => {
    let go = () => {};
    fake.s.hold = new Promise<void>((r) => (go = r));
    usePlayer.getState().playIndex(1);
    usePlayer.setState({ loading: true });
    usePlayer.getState().seek(90_000);
    expect(fake.seek).not.toHaveBeenCalled();
    go();
    await flush();
    expect(fake.seek).toHaveBeenLastCalledWith(90);
  });
});
