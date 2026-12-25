import { describe, expect, it } from "vitest";
import { albumTitle, releaseRole, splitCredits } from "./credits";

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
  it("takes producers after a dash and without a space", () => {
    expect(splitCredits("FUCK YEAH - prod. diklor", ["Dmtboy"])).toMatchObject({ title: "FUCK YEAH", prod: ["diklor"] });
    expect(splitCredits("ONLINE - prod. takizava, diklor", ["Dmtboy"], false)).toMatchObject({ title: "ONLINE", prod: ["takizava", "diklor"] });
    expect(splitCredits("M4A1 (prod.by XEKURO)", ["a"])).toMatchObject({ title: "M4A1", prod: ["XEKURO"] });
    for (const t of ["Love - prodigy", "Kings - product of", "Song (prodigy mix)"]) expect(splitCredits(t, ["a"]).title).toBe(t);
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

describe("releaseRole", () => {
  const k = "shinyruby";
  it("a joint single is the second artist's own, «with» the first", () => {
    expect(releaseRole({ artists: ["Lxner"], track_count: 1 }, [{ title: "Sakura", artists: ["Lxner", "Shiny Ruby"] }], k)).toEqual({
      own: true,
      with: ["Lxner"],
    });
  });
  it("a feat single is not", () => {
    expect(releaseRole({ artists: ["Lxner"], track_count: 1 }, [{ title: "Sakura (feat. Shiny Ruby)", artists: ["Lxner", "Shiny Ruby"] }], k).own).toBe(false);
  });
  it("two tracks of twelve stay «also on»", () => {
    const t = { title: "x", artists: ["Lxner", "Shiny Ruby"], track_no: 3 };
    expect(releaseRole({ artists: ["Lxner"], track_count: 12 }, [t, { ...t, track_no: 5 }], k).own).toBe(false);
  });
  it("the lead's joint release says with whom; a solo one says nothing", () => {
    expect(releaseRole({ artists: ["Shiny Ruby"], track_count: 1 }, [{ title: "a", artists: ["Shiny Ruby", "6wounds"] }], k).with).toEqual(["6wounds"]);
    expect(releaseRole({ artists: ["Shiny Ruby"], track_count: 2 }, [{ title: "a", artists: ["Shiny Ruby", "x"] }, { title: "b", artists: ["Shiny Ruby"] }], k).with).toEqual([]);
  });
});
