import { describe, expect, it } from "vitest";

import { dropAfter, moved, pickRows } from "./rows";

const K = ["a", "b", "c", "d", "e"];

describe("rows", () => {
  it("picks one, a range, and drops one", () => {
    let s = pickRows(K, new Set(), "b", null);
    s = pickRows(K, s, "d", "b");
    expect([...s].sort()).toEqual(["b", "c", "d"]);
    expect([...pickRows(K, s, "c", null)].sort()).toEqual(["b", "d"]);
    expect([...pickRows(K, new Set(), "c", "gone")]).toEqual(["c"]);
  });

  const drop = (moving: string[], active: string, over: string) => {
    const after = dropAfter(K, moving, active, over);
    return after === undefined ? K.join("") : moved(K, (x) => x, moving, after).join("");
  };
  it("drops where the row under the pointer was", () => {
    expect(drop(["a"], "a", "c")).toBe("bcade");
    expect(drop(["d"], "d", "b")).toBe("adbce");
    expect(drop(["c"], "c", "a")).toBe("cabde");
    expect(drop(["a"], "a", "a")).toBe("abcde");
  });
  it("moves a group together", () => {
    expect(drop(["a", "c"], "a", "d")).toBe("bdace");
    expect(drop(["b", "e"], "e", "c")).toBe("abecd");
    expect(drop(["a", "e"], "e", "b")).toBe("aebcd");
    expect(drop(["a", "c"], "a", "c")).toBe("abcde");
  });
});
