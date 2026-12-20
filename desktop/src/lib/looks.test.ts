import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Item } from "./layout";

vi.mock("../player/store", () => ({ usePlayer: Object.assign(() => null, { getState: () => ({}), subscribe: () => {} }) }));
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: () => {} });
vi.stubGlobal("window", { addEventListener: () => {} });
vi.useFakeTimers();
const { addLook, applyLook, BUILT_IN, currentLook, lookCode, readLook, sameLook, SIMPLE, STANDARD, startLooks, useLooks } = await import("./looks");
const { useLayout } = await import("./layout");
const { useTheme } = await import("./theme");
const { useUI } = await import("./nav");
const { useToast } = await import("./toast");

const [simple, base] = BUILT_IN;
const L = () => useLooks.getState();
const on = () => [...BUILT_IN, ...L().looks].find((l) => l.id === L().active)?.name;
const settle = () => vi.advanceTimersByTime(600);
const undo = () => useToast.getState().toast!.action!.run();

describe("interfaces", () => {
  it("a new install gets the simple one, an existing one keeps what it had", () => {
    startLooks(true);
    expect(on()).toBe("Упрощённый");
    expect(sameLook(currentLook(), SIMPLE)).toBe(true);
    const shown = (z: "sidebar" | "home") => useLayout.getState().zones[z].filter((i) => !i.hidden).map((i) => i.id);
    expect(shown("sidebar")).toEqual(["home", "library", "review", "favorites"]);
    expect(shown("home").slice(0, 3)).toEqual(["search", "flow", "new-releases"]);
    expect(shown("home")).not.toContain("greeting");
    for (const b of [simple, base]) {
      useLayout.getState().setOpt("player", "queue", "side", "left");
      applyLook(b);
      const at = useLayout.getState().zones.player;
      for (const id of ["viz", "flow", "lyrics", "queue"]) expect(at.find((i) => i.id === id && !i.hidden)).toBeTruthy();
      expect(at.find((i) => i.id === "queue")!.opts?.side).toBe("right");
      expect(useUI.getState().plain).toBe(false);
    }

    // used before there were interfaces, with changes
    applyLook(base);
    useUI.getState().setVizStyle("fog");
    useLooks.setState({ looks: [], active: "" });
    const was = currentLook();
    startLooks(false);
    expect(on()).toBe("Мой интерфейс");
    expect(currentLook()).toEqual(was);
    // and without any
    applyLook(base);
    useLooks.setState({ looks: [], active: "" });
    startLooks(false);
    expect(on()).toBe("Базовый");
    // the defaults of 1.0.1, never changed: not «Базовый», the page stays
    useLayout.getState().replaceAll({}, {});
    useUI.getState().setVizStyle("circle");
    const before = currentLook();
    expect(before.zones.home!.map((i) => i.id)).toEqual(["greeting", "flow", "new-releases", "top-artists", "recent", "added-albums"]);
    useLooks.setState({ looks: [], active: "" });
    startLooks(false);
    expect(on()).toBe("Мой интерфейс");
    expect(currentLook()).toEqual(before);
    applyLook(base);
    useLooks.setState({ looks: [], active: "base" });
    expect(L().looks).toEqual([]);
  });

  describe("changes", () => {
    beforeEach(() => {
      useLooks.setState({ looks: [], active: "base" });
      applyLook(base);
      settle();
      useLooks.setState({ looks: [], active: "base" });
    });

    it("of a built-in one become an own one, which is kept up to date", () => {
      useUI.getState().setVizStyle("fog");
      settle();
      expect(on()).toBe("Мой интерфейс");
      useLayout.getState().set("stats", [{ id: "genres" }, { id: "tiles", hidden: true }]);
      settle();
      expect(L().looks).toHaveLength(1);
      const mine = currentLook();
      applyLook(base);
      expect(sameLook(currentLook(), STANDARD)).toBe(true);
      undo();
      expect(currentLook()).toEqual(mine);
      expect(useLayout.getState().zones.stats.map((i) => i.id)).toEqual(["genres", "tiles"]);
    });

    it("the colours are not a part of it", () => {
      useTheme.getState().setManualAccent("#112233");
      settle();
      expect(on()).toBe("Базовый");
      applyLook(simple);
      expect(useTheme.getState().manualAccent).toBe("#112233");
    });

    it("made right before a switch are not lost, folding «Любимое» is not one", () => {
      useLayout.getState().setOpt("sidebar", "favorites", "folded", true);
      settle();
      expect(on()).toBe("Базовый");
      useUI.getState().setVizStyle("fog");
      applyLook(simple);
      expect(L().looks[0].look.viz.style).toBe("fog");
      expect(useLayout.getState().zones.sidebar.find((i) => i.id === "favorites")?.opts?.folded).toBe(true);
    });

    it("a copy gets a free name, a deleted one can be returned", () => {
      L().save(" Ночь ");
      L().save("ночь");
      expect(L().looks.map((l) => l.name)).toEqual(["Ночь", "ночь 2"]);
      L().remove(L().active);
      expect(on()).toBe("Базовый");
      undo();
      expect(on()).toBe("ночь 2");
    });

    it("one saved by an older version: the round cover stays, the new blocks come in", () => {
      const home = [{ id: "recent" }, { id: "flow" }];
      applyLook({ id: "x", name: "x", look: { ...STANDARD, viz: { style: "dots", scale: 0.5, disk: false, coverBg: true }, zones: { home }, known: { home: ["flow", "recent", "new-releases", "top-artists", "added-albums"] } } });
      expect(useUI.getState().vizCover).toBe("round");
      expect(useLayout.getState().zones.home.map((i) => i.id)).toEqual(["greeting", "recent", "flow"]);
    });
  });
});

it("somebody else's interface: there and back, only what this version knows is taken", async () => {
  vi.useRealTimers();
  const back = await readLook(`держи: ${await lookCode({ name: "Мой", look: SIMPLE })}`);
  expect(back!.name).toBe("Мой");
  expect(sameLook(back!.look, SIMPLE)).toBe(true);
  addLook(back!);
  expect(on()).toBe("Мой");
  const bad = {
    viz: { style: "evil", scale: 99, coverBg: true },
    zones: { home: [{ id: "flow", opts: { view: "nope", x: 1 } }, { id: "flow" }, { id: "hack" }], sidebar: [], other: [] },
    known: { home: [1] },
  };
  const got = (await readLook(await lookCode({ name: "", look: bad as never })))!;
  expect(got.name).toBe("Интерфейс от друга");
  expect(got.look.viz).toEqual({ style: "dots", scale: 0.75, cover: "disk", coverBg: true });
  expect(got.look.zones.home).toEqual([{ id: "flow" }]);
  expect(await readLook("привет")).toBeNull();
  expect(await readLook("hearth-look:1:abc")).toBeNull();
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
