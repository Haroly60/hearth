// Round 159 (owner 2026-12-25): in the library's tracks a right click on the album's name is the album's menu.
// HEARTH_SILENT=1 HEARTH_DATA=<a COPY> node scripts/r159check.mjs     (~10 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, m), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r159-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950));
  await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
  const rows = page.locator("main .track-row");
  await rows.first().waitFor();
  await page.waitForTimeout(600);
  const menu = page.locator("div.fixed.z-50").first();
  const text = async () => (await page.waitForTimeout(150), (await menu.count()) ? (await menu.innerText()).replace(/\n/g, " | ") : "");
  const r = rows.nth(1);
  const album = r.locator("button.text-left");
  const name = await album.innerText();
  await album.click({ button: "right" });
  ok(`on the album «${name}», its menu`, (await text()).includes("Поток по альбому"), await text());
  await page.locator("div.fixed.z-50 button", { hasText: "К альбому" }).click();
  await page.waitForTimeout(600);
  ok("«К альбому» leads there", (await page.locator("main h1").first().getAttribute("title") ?? (await page.locator("main h1").first().innerText())).length > 0 && name.toLowerCase().startsWith((await page.locator("main h1").first().innerText()).toLowerCase().slice(0, 5)), await page.locator("main h1").first().innerText());
  await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
  await page.waitForTimeout(600);
  await r.locator(".credit-title").click({ button: "right" });
  ok("on the title, the track's", (await text()).includes("Поток по треку"));
  await page.keyboard.press("Escape");
  for (const i of [0, 1]) await rows.nth(i).click({ modifiers: ["Control"], position: { x: 20, y: 10 } });
  await album.click({ button: "right" });
  ok("two are selected, the menu of both", !!(await text()) && !(await text()).includes("Поток по альбому"), (await text()).slice(0, 80));
} finally {
  await app.close();
}
