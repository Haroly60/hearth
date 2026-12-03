import { describe, expect, it } from "vitest";

import { likedThenPlays } from "./order";

const t = (id: string, title: string, liked = 0) => ({ id, title, liked });

describe("likedThenPlays", () => {
  it("liked > listens > zero listens, stable on ties", () => {
    const list = [t("z0", "Яблоко"), t("p5", "Б"), t("l1", "В", 1), t("p9", "А"), t("z1", "Арбуз"), t("l2", "А", 1), t("d", "Г", -1)];
    const plays = new Map([["p5", 5], ["p9", 9], ["l1", 1], ["d", 3]]);
    const ids = likedThenPlays(list, plays).map((x) => x.id);
    // liked (l1 has more plays than l2), then 9, 5, 3 (a dislike is just «not liked»), then the zero-play ones by title
    expect(ids).toEqual(["l1", "l2", "p9", "p5", "d", "z1", "z0"]);
    // the input order does not matter
    expect(likedThenPlays([...list].reverse(), plays).map((x) => x.id)).toEqual(ids);
  });
});
