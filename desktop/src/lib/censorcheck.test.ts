import { expect, test, vi } from "vitest";

const censorCheck = vi.fn();
vi.mock("./api", () => ({ api: { censorCheck: (id: string) => censorCheck(id) } }));
import type { CensorCheck, Track } from "./api";
import { checkText, going, startCheck, useChecks } from "./censorcheck";
import { useToast } from "./toast";

const c = (p: Partial<CensorCheck>) => ({ id: "i", result: "clean", lost: 0, compared: 0, at_ms: null, reason: null, stage: null, track: null, ...p }) as CensorCheck;
const track = { id: "t", title: "Трек" } as Track;

test("every outcome says whether the file changed", () => {
  expect(checkText("Трек", c({ result: "clean", compared: 2 }))[1]).toContain("Файл прежний");
  expect(checkText("Трек", c({ result: "replaced", lost: 2 }))).toEqual(["«Трек»: была цензура, заменил на оригинал", "Было заглушено или изменено: 2 слова. Лайки и плейлисты на месте"]);
  expect(checkText("Трек", c({ result: "unknown", reason: "сеть не отвечает" }))[1]).toBe("сеть не отвечает");
  expect(checkText("Трек")[0]).toContain("Проверяю");
  expect([going(undefined), going("waiting"), going("clean")]).toEqual([true, true, false]);
});

test("a check that did not start is told, one pressed twice is one card", async () => {
  censorCheck.mockRejectedValueOnce(new Error("POST /x: 409 нет файла"));
  await startCheck(track);
  expect(useToast.getState().toast?.text).toContain("файла этого трека нет");
  expect(useChecks.getState().checks).toEqual([]);
  censorCheck.mockResolvedValue({ id: "i" });
  await startCheck(track);
  await startCheck(track);
  expect(useChecks.getState().checks).toEqual([{ id: "i", title: "Трек" }]);
});
