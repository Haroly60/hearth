import { describe, expect, it } from "vitest";

import { smartShuffle } from "./shuffle";

export function seeded(seed: number) {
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

import { pickRotation, rotationWeight } from "./shuffle";

describe("rotation", () => {
  it("weight is 0 right after playing and grows to 1 after a lap", () => {
    expect(rotationWeight(10, 10, 10)).toBe(0);
    expect(rotationWeight(10, 11, 10)).toBe(0); // currently playing
    expect(rotationWeight(10, 12, 10)).toBeGreaterThan(0);
    expect(rotationWeight(10, 13, 10)).toBeGreaterThan(rotationWeight(10, 12, 10));
    expect(rotationWeight(10, 20, 10)).toBe(1);
    expect(rotationWeight(undefined, 5, 10)).toBe(1);
  });

  it("never repeats the just-played track and spreads plays over the album", () => {
    const pool = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}` }));
    const last = new Map<string, number>();
    const rnd = seeded(7);
    const counts = new Map<string, number>();
    let prev = "";
    for (let clock = 1; clock <= 2000; clock++) {
      const t = pickRotation(pool, last, clock, rnd)!;
      expect(t.id).not.toBe(prev);
      prev = t.id;
      last.set(t.id, clock);
      counts.set(t.id, (counts.get(t.id) ?? 0) + 1);
    }
    for (const n of counts.values()) expect(n).toBeGreaterThan(150);
  });
});
