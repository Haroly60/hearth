import { expect, test, vi } from "vitest";

vi.mock("../player/store", () => ({ usePlayer: { getState: () => ({}) } }));
vi.mock("./api", () => ({ api: {} }));
import { listenFrom } from "./complaint";

test("the version found is heard from a little before the place complained about", () => {
  expect(listenFrom(61_000, 180_000)).toBe(46_000);
  expect(listenFrom(5_000, 180_000)).toBe(0);
  expect(listenFrom(170_000, 120_000)).toBe(0); // the new version is shorter
  expect(listenFrom(null, 120_000)).toBe(0);
});
