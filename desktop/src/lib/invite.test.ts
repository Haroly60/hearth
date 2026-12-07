import { describe, expect, it } from "vitest";

import { fromAnywhere, makeInvite, parseInvite } from "./invite";

describe("invitation", () => {
  const a = ["pc.tail1.ts.net:47801", "100.100.95.36:47801", "192.168.0.103:47801"];
  it("survives a messenger", () => {
    expect(parseInvite(makeInvite("ABCD-2345", a))).toEqual({ code: "ABCD-2345", url: a.join(" ") });
    expect(parseInvite(`привет, вот:\n${makeInvite("ABCD-2345", a)}\nжду`)?.url).toBe(a.join(" "));
  });
  it("is not made of a part", () => {
    expect(parseInvite("ABCD-2345")).toBeNull();
    expect(parseInvite("192.168.0.103:47801")).toBeNull();
    expect(parseInvite("")).toBeNull();
  });
  it("knows the addresses that work from another network", () => {
    expect(a.map(fromAnywhere)).toEqual([true, true, false]);
    expect(fromAnywhere("100.200.1.1:47801")).toBe(false);
  });
});
