import { expect, test } from "vitest";

import { isShareFile, isShareLink } from "./sharelink";

test("a shared message is told from a search", () => {
  expect(isShareLink("Alb\nСкопируй это сообщение целиком и вставь в поиск Hearth:\nhearth:1:eNq_-9")).toBe(true);
  expect(isShareLink("вставь в поиск Hearth:hearth:1:eNq")).toBe(true); // a one-line field eats the line breaks
  expect(isShareLink("Alb (часть 1 из 2)\nhearth:2:AAq+9=a.")).toBe(true);
  for (const q of ["hearth", "Hearth: 1", "https://music.youtube.com/watch?v=abc", "hearth:1:"]) expect(isShareLink(q)).toBe(false);
  expect([isShareFile("Alb.hearth"), isShareFile("a.HEARTH"), isShareFile("a.hearth.zip")]).toEqual([true, true, false]);
});
