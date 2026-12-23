import { expect, test } from "vitest";

import { driftAt } from "./drift";

test("the cover background goes there and back without a jump", () => {
  const nums = (ms: number) => driftAt(ms).match(/-?[\d.]+(?=%|\)$)/g)!.map(Number);
  expect(nums(0)).toEqual([-2, -1.5, 1.12]);
  expect(nums(24_000)).toEqual([2, 1, 1.18]);
  expect(nums(48_000)).toEqual([-1, 2, 1.14]);
  expect(nums(96_000)).toEqual(nums(0));
  let big = 0; // % of the window between two of its 12 pictures a second
  for (let ms = 0; ms < 96_000; ms += 83) big = Math.max(big, ...nums(ms).slice(0, 2).map((v, i) => Math.abs(v - nums(ms + 83)[i])));
  expect(big).toBeLessThan(0.03); // under half a pixel on 1440
});
