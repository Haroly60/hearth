import { describe, expect, it } from "vitest";

import { isSkit, withoutSkits } from "./short";

const t = (id: string, title: string, sec: number) => ({ id, title, duration_ms: sec * 1000 }) as never;
const ids = (l: { id: string }[]) => l.map((x) => x.id).join(" ");
const lib = { source: "library", id: null, name: "" } as const;

describe("shuffle without skits (owner 2026-12-17/18)", () => {
  it("a skit is the word and under 1.5 min", () => {
    expect(isSkit(t("a", "XXX (Скит)", 23))).toBe(true);
    expect(isSkit(t("a", "MASS (Intro)", 83))).toBe(true);
    expect(isSkit(t("a", "Закат. (Оутро)", 66))).toBe(true);
    expect(isSkit(t("a", "рядом (Outro)", 119))).toBe(false); // a full song made as an outro
    expect(isSkit(t("a", "EXTERMINATION (Outro)", 214))).toBe(false);
    expect(isSkit(t("a", "Track 2", 50))).toBe(false); // WENARO «27mix»: short songs
    expect(isSkit(t("a", "Introvert", 60))).toBe(false);
  });
  const list = [t("skit", "Алло! (Скит)", 43), t("a", "Track 1", 55), t("b", "B", 180)];
  it("a shuffled Library or artist leaves them out; an album, a playlist and the setting off do not", () => {
    expect(ids(withoutSkits(list, lib, true))).toBe("a b");
    expect(ids(withoutSkits(list, { ...lib, source: "artist" }, true))).toBe("a b");
    expect(ids(withoutSkits(list, { ...lib, source: "album" }, true))).toBe("skit a b");
    expect(ids(withoutSkits(list, { ...lib, source: "playlist" }, true))).toBe("skit a b");
    expect(ids(withoutSkits(list, lib, false))).toBe("skit a b");
  });
  it("the chosen one stays", () => {
    expect(ids(withoutSkits(list, lib, true, list[0]))).toBe("skit a b");
  });
});
