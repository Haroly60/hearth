import { describe, expect, it, vi } from "vitest";

const mem = new Map<string, string>();
// a layout saved before there were pairs
mem.set("hearth.layout.v1", JSON.stringify({ zones: { flow: [{ id: "hero" }, { id: "history" }, { id: "discoveries" }] }, known: { flow: ["hero", "history", "discoveries"] } }));
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
const { dropAt, knownWidgets, moveItem, removeItem, rowsOf, useLayout } = await import("./layout");
type Items = Parameters<typeof rowsOf>[1];

const show = (i: Items, z: "home" | "flow" = "home") => rowsOf(z, i).map((r) => r.map((x) => x.id).join("+")).join(" ");
const list: Items = [{ id: "flow" }, { id: "recent" }, { id: "top-artists" }, { id: "top-tracks", beside: true }, { id: "playlists" }];

describe("blocks side by side", () => {
  it("move: beside, swap, out of a pair, a row of its own", () => {
    expect(show(list)).toBe("flow recent top-artists+top-tracks playlists");
    expect(show(moveItem("home", list, "playlists", { to: "beside", id: "recent", side: 0 }))).toBe("flow playlists+recent top-artists+top-tracks");
    expect(show(moveItem("home", list, "top-artists", { to: "swap", id: "top-tracks" }))).toBe("flow recent top-tracks+top-artists playlists");
    expect(show(moveItem("home", list, "flow", { to: "swap", id: "top-tracks" }))).toBe("top-tracks recent top-artists+flow playlists");
    expect(show(moveItem("home", list, "top-artists", { to: "row", at: 0 }))).toBe("top-artists flow recent top-tracks playlists");
    expect(show(moveItem("home", list, "flow", { to: "row", at: 4 }))).toBe("recent top-artists+top-tracks playlists flow");
  });
  it("the half left alone does not stick to the block above", () => {
    expect(show(removeItem("home", list, "top-artists"))).toBe("flow recent top-tracks playlists");
  });
  it("«Поток» itself is never half of a row", () => {
    expect(show([{ id: "hero" }, { id: "history", beside: true }], "flow")).toBe("hero history");
  });
  it("the pointer: edges = between, the middle = beside, a full pair = swap", () => {
    const b = (left: number, right: number, top: number) => ({ left, right, top, bottom: top + 40 });
    const rows = [
      [{ id: "flow", box: b(0, 200, 0) }],
      [{ id: "recent", box: b(0, 200, 50) }],
      [{ id: "top-artists", box: b(0, 95, 100) }, { id: "top-tracks", box: b(105, 200, 100) }],
    ];
    const at = (id: string, x: number, y: number) => dropAt("home", rows, id, x, y);
    expect(at("flow", 20, 70)).toEqual({ to: "beside", id: "recent", side: 0 });
    expect(at("flow", 180, 70)).toEqual({ to: "beside", id: "recent", side: 1 });
    expect(at("flow", 20, 88)).toEqual({ to: "row", at: 2 });
    expect(at("flow", 20, 52)).toBeNull(); // where it is
    expect(at("top-artists", 150, 120)).toEqual({ to: "swap", id: "top-tracks" });
    expect(at("top-artists", 20, 120)).toBeNull();
    expect(at("top-artists", 20, 138)).toEqual({ to: "row", at: 3 }); // out of the pair
    expect(at("flow", 20, 400)).toEqual({ to: "row", at: 3 });
    expect(dropAt("stats", [[{ id: "days", box: b(0, 200, 0) }], [{ id: "hours", box: b(0, 200, 50) }]], "hours", 20, 18)).toEqual({ to: "row", at: 0 });
  });
  it("an older saved layout gets the default pair once, a later split stays", () => {
    const flow = () => show(useLayout.getState().zones.flow, "flow");
    expect(flow()).toBe("hero history+discoveries");
    useLayout.getState().replaceAll({ flow: [{ id: "hero" }, { id: "history" }, { id: "discoveries" }] }, knownWidgets());
    expect(flow()).toBe("hero history discoveries");
  });
});

describe("the greeting and the search", () => {
  const b = (left: number, right: number, top: number) => ({ left, right, top, bottom: top + 40 });
  it("may share a row with each other and with nothing else", () => {
    expect(rowsOf("home", [{ id: "greeting" }, { id: "search", beside: true }]).length).toBe(1);
    expect(rowsOf("home", [{ id: "greeting" }, { id: "recent", beside: true }]).length).toBe(2);
    expect(rowsOf("home", [{ id: "recent" }, { id: "search", beside: true }]).length).toBe(2);
    const alone = [[{ id: "greeting", box: b(0, 200, 0) }], [{ id: "search", box: b(0, 200, 50) }], [{ id: "recent", box: b(0, 200, 100) }]];
    expect(dropAt("home", alone, "search", 150, 20)).toEqual({ to: "beside", id: "greeting", side: 1 });
    expect(dropAt("home", alone, "recent", 150, 20)?.to).toBe("row");
    const pair = [[{ id: "greeting", box: b(0, 100, 0) }, { id: "search", box: b(100, 200, 0) }], [{ id: "recent", box: b(0, 200, 50) }]];
    expect(dropAt("home", pair, "recent", 50, 12)?.to).toBe("row");
    expect(dropAt("home", pair, "search", 50, 20)).toEqual({ to: "swap", id: "greeting" });
  });
});
