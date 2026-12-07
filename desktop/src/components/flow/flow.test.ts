import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("window", {});
vi.mock("../../player/engine", () => ({ engine: {} }));
const { makeEnvelopes, makeSpring } = await import("./audio");
const { seat } = await import("./tiles");
const { makeFront } = await import("./points");
const { plate } = await import("./dotcover");
const { makeGlide, mistTones, toLab, toRgb } = await import("./tones");

const raw = (v: number) => ({ bass: v, mid: v, high: v, level: v });

describe("what the scenes hear", () => {
  it("a hit rises fast, falls slowly, and a steady loud sound does not hold the effects at their maximum", () => {
    const e = makeEnvelopes();
    for (let i = 0; i < 300; i++) e.step(1 / 30, raw(0.3));
    const rest = e.heard.bass;
    e.step(1 / 30, raw(0.8));
    e.step(1 / 30, raw(0.8));
    const top = e.heard.bass;
    expect(top).toBeGreaterThan(rest + 0.3);
    e.step(1 / 30, raw(0.3));
    e.step(1 / 30, raw(0.3));
    expect(e.heard.bass).toBeGreaterThan(rest + (top - rest) * 0.6);
    for (let i = 0; i < 600; i++) e.step(1 / 30, raw(0.9));
    expect(e.heard.bass).toBeLessThan(0.5);
  });

  it("one hit is one hit, and silence settles everything", () => {
    const e = makeEnvelopes();
    for (let i = 0; i < 90; i++) e.step(1 / 30, raw(0.2));
    const hits = [0.8, 0.8, 0.8, 0.2, 0.2, 0.8].map((v) => e.step(1 / 30, raw(v)).hit);
    expect(hits).toEqual([true, false, false, false, false, true]);
    for (let i = 0; i < 300; i++) e.step(1 / 30, null);
    expect(Math.max(e.heard.bass, e.heard.mid, e.heard.high, e.heard.level)).toBeLessThan(0.02);
  });

  it("the spring settles and survives a late frame", () => {
    const s = makeSpring();
    for (const dt of [0.2, 0.2, 0.033, 0.1]) expect(Math.abs(s.step(dt, 1))).toBeLessThan(1.5);
    for (let i = 0; i < 90; i++) s.step(1 / 30, 1);
    expect(s.x).toBeCloseTo(1, 2);
  });
});

describe("covers", () => {
  const order = [2, 0, 3, 1];
  it("a new play changes one tile", () => {
    const now = [1, 0, 2, 3].map((p) => ["a", "b", "c", "d"][p]);
    const places = seat(now, ["new", "a", "b", "c"], order);
    const next = places.map((p) => ["new", "a", "b", "c"][p]);
    expect(next.filter((h, i) => h !== now[i])).toEqual(["new"]);
    expect([...places].sort()).toEqual([0, 1, 2, 3]);
  });

  it("repeated covers and a short list", () => {
    expect([...seat([null, null, null, null], ["a", "b", "a", "b"], order)].sort()).toEqual([0, 1, 2, 3]);
    expect(seat(["a", null, null, null], ["a"], order).filter((p) => p >= 0)).toEqual([0]);
  });
});

describe("colours", () => {
  it("OKLab there and back", () => {
    for (const c of [[0, 0, 0], [255, 255, 255], [200, 40, 90], [12, 130, 240]] as [number, number, number][])
      toRgb(toLab(c)).forEach((v, i) => expect(Math.abs(v - c[i])).toBeLessThanOrEqual(1));
  });

  it("never acid, never black; a grey cover stays nearly grey", () => {
    for (const p of [["#00ff00", "#ff00ff"], ["#ffff00"], ["#000000", "#050505"], null])
      for (const [L, a, b] of mistTones(p, "#88aaff")) {
        expect(L).toBeGreaterThan(0.3);
        expect(L).toBeLessThan(0.8);
        expect(Math.hypot(a, b)).toBeLessThan(0.105);
      }
    for (const [, a, b] of mistTones(["#101010", "#dddddd"], "#88aaff")) expect(Math.hypot(a, b)).toBeLessThan(0.07);
  });

  it("another palette: gets there without a jump", () => {
    const g = makeGlide(1);
    g.step([[0.5, 0, 0]], 0.1);
    g.step([[0.7, 0.1, 0]], 0.1);
    expect(g.now[0][0]).toBeCloseTo(0.52);
    let n = 0;
    while (g.step([[0.7, 0.1, 0]], 0.1)) n++;
    expect(n).toBeLessThan(80);
    expect(g.now[0]).toEqual([0.7, 0.1, 0]);
  });
});

describe("«Обложка» из точек", () => {
  const px = (...v: number[]) => Uint8ClampedArray.from(v.flatMap((x) => [x, x, x, 255]));
  const light = (p: Uint8Array) => [...p].filter((_, i) => i % 4 === 3);
  it("a very dark cover still has light and dark dots, an even one stays even", () => {
    const l = light(plate(px(...Array.from({ length: 100 }, (_, i) => i * 0.5))));
    expect(Math.max(...l) - Math.min(...l)).toBeGreaterThan(200);
    const flat = light(plate(px(...Array.from({ length: 100 }, (_, i) => 60 + (i % 2)))));
    expect(Math.max(...flat) - Math.min(...flat)).toBeLessThan(40);
  });

  it("a third picture waits for the second, nothing jumps", () => {
    const f = makeFront<string>(1, (a, b) => a === b);
    f.step("a", 0.1, false);
    expect(f.s.k).toBe(1);
    f.step("b", 0.1, false);
    f.step("b", 0.1, false);
    expect([f.s.from, f.s.to]).toEqual(["a", "b"]);
    f.step("c", 0.1, false);
    expect(f.s.to).toBe("b");
    for (let i = 0; i < 4; i++) f.step("c", 0.1, false);
    expect([f.s.from, f.s.to]).toEqual(["b", "c"]);
  });
});
