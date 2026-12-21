import { describe, expect, it } from "vitest";
import { albumTitle, splitCredits } from "./credits";

describe("splitCredits", () => {
  it("moves a feat the artists lack and keeps the producers apart", () => {
    expect(splitCredits("Паранойя (feat. marilyn) [prod. by branwen]", ["drowsyy"])).toEqual({
      title: "Паранойя",
      artists: ["drowsyy", "marilyn"],
      prod: ["branwen"],
    });
  });
  it("does not repeat a feat already among the artists", () => {
    expect(splitCredits("clean kill (feat. deth coni)", ["Funeral", "Deth Coni"]).artists).toEqual(["Funeral", "Deth Coni"]);
  });
  it("splits producers on x and commas", () => {
    expect(splitCredits("UBER, Pt. 2 (prod. by TINIK x ТРИНОЛЬДВА)", ["drowsyy"])).toMatchObject({
      title: "UBER, Pt. 2",
      prod: ["TINIK", "ТРИНОЛЬДВА"],
    });
    expect(splitCredits("nwb (Prod. Drowsyy, Meroshi)", ["drowsyy"]).prod).toEqual(["Drowsyy", "Meroshi"]);
  });
  it("takes a bare ft. at the end", () => {
    expect(splitCredits("Track 10 ft. miitsu", ["WENARO", "miitsu"])).toMatchObject({ title: "Track 10", artists: ["WENARO", "miitsu"] });
  });
  it("leaves words that only look like credits", () => {
    expect(splitCredits("phaseshift", ["drowsyy"]).title).toBe("phaseshift");
    expect(splitCredits("Lift (Remix)", ["a"]).title).toBe("Lift (Remix)");
  });
  it("takes bracketed credits of an upload too, but not a bare tail", () => {
    expect(splitCredits("Паранойя (feat. marilyn) [prod. by branwen]", ["drowsyy"], false)).toEqual({
      title: "Паранойя",
      artists: ["drowsyy", "marilyn"],
      prod: ["branwen"],
    });
    expect(splitCredits("Люби ft. кто-то там", ["x"], false).title).toBe("Люби ft. кто-то там");
  });
  it("never empties a title", () => {
    expect(splitCredits("(prod. by someone)", ["a"]).title).toBe("(prod. by someone)");
  });
});

describe("albumTitle", () => {
  it("drops credits and the Single tail", () => {
    expect(albumTitle("Склеить (feat. suziksss) - Single")).toBe("Склеить");
    expect(albumTitle("Кома (prod. drowsyy b)")).toBe("Кома");
  });
});
