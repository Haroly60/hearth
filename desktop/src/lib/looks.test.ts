import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Item } from "./layout";

vi.mock("../player/store", () => ({ usePlayer: Object.assign(() => null, { getState: () => ({}), subscribe: () => {} }) }));
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: () => {} });
const { applyLook, currentLook, STANDARD, useLooks } = await import("./looks");
const { useLayout } = await import("./layout");
const { useTheme } = await import("./theme");
const { useUI } = await import("./nav");
const { useToast } = await import("./toast");

const home = () => useLayout.getState().zones.stats.map((i) => i.id);

describe("«Наборы оформления»", () => {
  beforeEach(() => {
    useLooks.setState({ looks: [] });
    applyLook("", STANDARD);
  });

  it("bring back colours, visualizer and layout, a removed widget stays removed", () => {
    useTheme.getState().setManualAccent("#112233");
    useUI.getState().setVizStyle("fog");
    useLayout.getState().set("stats", [{ id: "genres" }, { id: "tiles", hidden: true }]);
    useLooks.getState().save(" Ночь ");
    const mine = currentLook();
    applyLook("Стандартный", STANDARD);
    expect(home().length).toBeGreaterThan(2);
    expect(useUI.getState().vizStyle).toBe("circle");
    const saved = useLooks.getState().looks[0];
    expect(saved.name).toBe("Ночь");
    applyLook(saved.name, saved.look);
    expect(currentLook()).toEqual(mine);
    expect(home()).toEqual(["genres", "tiles"]);
  });

  it("switching can be undone, a later change does not touch the saved set", () => {
    useLooks.getState().save("a");
    useTheme.getState().setManualAccent("#abcdef");
    applyLook("a", useLooks.getState().looks[0].look);
    expect(useTheme.getState().manualAccent).toBe("#c8a26b");
    useToast.getState().toast!.action!.run();
    expect(useTheme.getState().manualAccent).toBe("#abcdef");
    useLayout.getState().setOpt("flow", "hero", "fog", false);
    expect(useLooks.getState().looks[0].look.zones.flow!.find((i) => i.id === "hero")!.opts?.fog).toBeUndefined();
  });

  it("the same name is overwritten, a deleted set can be returned", () => {
    useLooks.getState().save("a");
    useLooks.getState().save("A");
    expect(useLooks.getState().looks).toHaveLength(1);
    useLooks.getState().remove(useLooks.getState().looks[0].id);
    expect(JSON.parse(mem.get("hearth.looks.v1")!)).toEqual([]);
    useToast.getState().toast!.action!.run();
    expect(useLooks.getState().looks).toHaveLength(1);
  });

  it("a set saved by an older version: the round cover stays, the new blocks come in", () => {
    const home = [{ id: "recent" }, { id: "flow" }];
    applyLook("", { ...STANDARD, viz: { style: "dots", scale: 0.5, disk: false, coverBg: true }, zones: { home }, known: { home: ["flow", "recent", "new-releases", "top-artists", "added-albums"] } });
    expect(useUI.getState().vizCover).toBe("round");
    expect(useLayout.getState().zones.home.map((i) => i.id)).toEqual(["greeting", "recent", "flow"]);
    expect(useLayout.getState().zones.window).toHaveLength(2);
  });
});

it("every zone is in exactly one panel of the editor", async () => {
  const { PANELS, ZONES } = await import("./layout");
  expect(PANELS.flatMap((p) => p.zones).sort()).toEqual(ZONES.map((z) => z.zone).sort());
});

it("the options of «Очередь» and «Текст» move from their old items to the buttons", () => {
  const opts = (id: string) => useLayout.getState().zones.player.find((i) => i.id === id);
  const known = { player: ["quality", "viz", "lyrics", "flow", "volume", "queue"], window: ["track", "seek", "queue", "lyrics"] };
  const window: Item[] = [{ id: "track" }, { id: "seek", opts: { width: 40 } }, { id: "queue", opts: { side: "right" } }, { id: "lyrics", opts: { place: "center" } }];
  useLayout.getState().replaceAll({ window, player: [{ id: "queue" }, { id: "viz" }] }, known);
  expect(opts("queue")).toEqual({ id: "queue", opts: { side: "right" } });
  expect(opts("lyrics")).toEqual({ id: "lyrics", hidden: true, opts: { place: "center" } }); // the button had been removed
  expect(useLayout.getState().zones.window).toEqual(window.slice(0, 2));
  // removed, nothing configured: back as hidden, so that its options can be reached
  useLayout.getState().replaceAll({ player: [{ id: "viz" }] }, known);
  expect(opts("queue")?.hidden).toBe(true);
  expect(opts("volume")).toBeUndefined();
});
