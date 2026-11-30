import { describe, expect, it } from "vitest";

import { smartShuffle } from "./shuffle";

function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

describe("smartShuffle", () => {
  it("keeps all items and spreads artists apart", () => {
    const items = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, artist: "A", album: "x", liked: 0 })),
      ...Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, artist: "B", album: "y", liked: 0 })),
      ...Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, artist: "C", album: "z", liked: 0 })),
    ];
    for (let s = 1; s < 20; s++) {
      const out = smartShuffle(items, new Map(), seeded(s));
      expect(new Set(out.map((o) => o.id)).size).toBe(30);
      let maxRun = 1;
      let run = 1;
      for (let i = 1; i < out.length; i++) {
        run = out[i].artist === out[i - 1].artist ? run + 1 : 1;
        maxRun = Math.max(maxRun, run);
      }
      expect(maxRun).toBeLessThanOrEqual(2);
    }
  });

  it("pushes recently played tracks back", () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, artist: `A${i}`, album: null, liked: 0 }));
    const recent = new Map([["t0", 1]]);
    let sum = 0;
    for (let s = 1; s < 50; s++) sum += smartShuffle(items, recent, seeded(s)).findIndex((x) => x.id === "t0");
    expect(sum / 49).toBeGreaterThan(25);
  });
});
