import { describe, expect, it } from "vitest";

import { withoutShort } from "./short";

const t = (id: string, sec: number) => ({ id, duration_ms: sec * 1000 }) as never;
const ids = (l: { id: string }[]) => l.map((x) => x.id).join(" ");

describe("shuffle without short tracks (owner 2026-12-17)", () => {
  const list = [t("intro", 40), t("a", 200), t("skit", 20), t("b", 180)];
  it("a shuffled Library or artist leaves them out", () => {
    expect(ids(withoutShort(list, { source: "library", id: null, name: "" }, 60))).toBe("a b");
    expect(ids(withoutShort(list, { source: "artist", id: null, name: "" }, 60))).toBe("a b");
  });
  it("an album or a playlist plays whole, and so does everything with the setting off", () => {
    expect(ids(withoutShort(list, { source: "album", id: null, name: "" }, 60))).toBe("intro a skit b");
    expect(ids(withoutShort(list, { source: "playlist", id: null, name: "" }, 60))).toBe("intro a skit b");
    expect(ids(withoutShort(list, { source: "library", id: null, name: "" }, 0))).toBe("intro a skit b");
  });
  it("the chosen one stays, and all-short lists are not emptied", () => {
    expect(ids(withoutShort(list, { source: "library", id: null, name: "" }, 60, list[0]))).toBe("intro a b");
    const shorts = [t("x", 10), t("y", 20)];
    expect(ids(withoutShort(shorts, { source: "library", id: null, name: "" }, 60))).toBe("x y");
  });
});
