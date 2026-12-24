import { expect, it, vi } from "vitest";

const t = (id: string, preview = false) => ({ id, title: id, artists: ["A"], duration_ms: 1000, preview, liked: 0, file: id });
const tracksByIds = vi.fn(async (ids: string[]) => ids.filter((i) => i !== "gone").map((i) => t(i, true)));
vi.mock("../lib/api", () => ({ api: { tracksByIds, playEvent: vi.fn() }, coverUrl: () => null, streamUrl: () => "" }));
vi.mock("./engine", () => ({ engine: new Proxy({}, { get: (_, k) => (k === "playing" ? false : k === "currentId" ? () => null : () => 0) }) }));
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v) });
vi.stubGlobal("window", { addEventListener() {} });

const open = async (index: number) => {
  vi.resetModules();
  mem.set("hearth.player.v1", JSON.stringify({ queue: ["a", "gone", "find", "b"], original: ["a", "find"], index, positionMs: 700 }));
  const { usePlayer } = await import("./store");
  await usePlayer.getState().restore(new Map([["a", t("a")], ["b", t("b")]]) as never);
  const s = usePlayer.getState();
  return [s.queue.map((x) => x.id).join(), s.current()?.id, s.positionMs];
};
it("closed on a find of «Поток»: opens on it, at its second", async () => expect(await open(2)).toEqual(["a,find,b", "find", 700]));
it("closed on a track that is gone: the one after it, from the start", async () => expect(await open(1)).toEqual(["a,find,b", "find", 0]));
