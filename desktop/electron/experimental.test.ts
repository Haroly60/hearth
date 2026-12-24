import { expect, it } from "vitest";

import { isExperimental, newer, pickExperimental, type Release } from "./experimental";

const r = (tag_name: string, files = ["experimental.yml"], more: Partial<Release> = {}): Release => ({ tag_name, prerelease: true, draft: false, body: "## Что нового\n**звук**", assets: files.map((name) => ({ name })), ...more });

it("the newest experimental version with files for this system", () => {
  const list = [r("v1.3.0-exp.2"), r("v1.3.0-exp.10"), r("v1.3.0-exp.11", ["experimental-linux.yml"]), r("v1.3.0-exp.12", undefined, { draft: true }), r("v1.4.0-beta.1"), r("v1.2.3", undefined, { prerelease: false })];
  expect(pickExperimental(list, "1.2.3", "win32")).toEqual({ version: "1.3.0-exp.10", notes: "Что нового\nзвук" });
  expect(pickExperimental(list, "1.2.3", "linux")?.version).toBe("1.3.0-exp.11");
  expect(pickExperimental(list, "1.3.0-exp.10", "win32")).toBeNull();
  expect(pickExperimental(list, "1.3.0", "win32")).toBeNull(); // the stable one has caught up
});
it("versions", () => {
  expect(newer("1.3.0", "1.3.0-exp.4") && newer("1.3.0-exp.1", "1.2.9") && !newer("1.2.3", "1.2.3")).toBe(true);
  expect(isExperimental("1.3.0-exp.1") && !isExperimental("1.3.0-beta.1") && !isExperimental("1.3.0")).toBe(true);
});
