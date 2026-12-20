import { expect, it, vi } from "vitest";

const open = async (mem: Record<string, string>) => {
  vi.resetModules();
  vi.doMock("../player/store", () => ({ usePlayer: Object.assign(() => null, { getState: () => ({}), subscribe: () => {} }) }));
  vi.stubGlobal("localStorage", { ...mem, getItem: undefined });
  Object.defineProperties(localStorage, {
    getItem: { value: (k: string) => mem[k] ?? null, enumerable: false },
    setItem: { value: (k: string, v: string) => void (mem[k] = v), enumerable: false },
  });
  const { useLayout } = await import("./layout");
  return useLayout.getState().zones.home;
};

it("«Главная» changes for a new install only: who never touched the layout keeps the page they know", async () => {
  const old = await open({ "hearth.flow": "{}" });
  expect(old.map((i) => i.id)).toEqual(["greeting", "flow", "new-releases", "top-artists", "recent", "added-albums"]);
  expect(old.every((i) => !i.opts)).toBe(true);
  const now = await open({});
  expect(now.map((i) => i.id)).toEqual(["greeting", "flow", "new-releases", "top-artists", "liked-tracks", "recent", "added-albums"]);
  expect((await open({ "hearth.look.active": "base" })).map((i) => i.id)).toEqual(now.map((i) => i.id));
});
