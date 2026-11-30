import { describe, expect, it } from "vitest";

import { activeLine, parseLrc } from "./lrc";

describe("parseLrc", () => {
  it("parses line-synced LRC with metadata, repeats and offset", () => {
    const p = parseLrc("[ar:X]\n[offset:+200]\n[00:01.50]one\n[00:10.00][00:20.5]chorus\n[00:05.000]two\n");
    expect(p.synced).toBe(true);
    expect(p.lines.map((l) => [l.t, l.text])).toEqual([
      [1300, "one"],
      [4800, "two"],
      [9800, "chorus"],
      [20300, "chorus"],
    ]);
  });

  it("parses word-synced (enhanced) lines", () => {
    const p = parseLrc("[00:01.00]<00:01.00>Hello <00:01.50>world");
    expect(p.wordSynced).toBe(true);
    expect(p.lines[0].text).toBe("Hello world");
    expect(p.lines[0].words).toEqual([
      { t: 1000, text: "Hello " },
      { t: 1500, text: "world" },
    ]);
  });

  it("keeps plain text as unsynced lines", () => {
    const p = parseLrc("line a\n\nline b");
    expect(p.synced).toBe(false);
    expect(p.lines.map((l) => l.text)).toEqual(["line a", "line b"]);
  });

  it("finds the active line", () => {
    const { lines } = parseLrc("[00:01.00]a\n[00:02.00]b\n[00:03.00]c");
    expect(activeLine(lines, 500)).toBe(-1);
    expect(activeLine(lines, 2000)).toBe(1);
    expect(activeLine(lines, 99999)).toBe(2);
  });
});
