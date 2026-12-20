// A track turned on while an album downloads starts without waiting for the album track being fetched.
// Downloads for real: only on a data copy. HEARTH_DATA=<copy> [ROW=n] node scripts/listenlanecheck.mjs <album to add | 0> <album to hear>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [addId, hearId] = process.argv.slice(2).map(Number);
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-lane-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
if (addId) {
  await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), addId);
  await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
  await page.locator("button", { hasText: /Добавить (альбом|недостающие)/ }).first().click();
  await page.waitForSelector("text=/Добавляется/", { timeout: 30_000 });
  await page.waitForTimeout(4000); // the first album track is being fetched now
}
await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), hearId);
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
const t0 = Date.now();
await page.locator("div.group.grid").nth(Number(process.env.ROW ?? 2)).click({ position: { x: 200, y: 10 } });
for (let i = 0; i < 300; i++) {
  const p = await page.evaluate(() => window.__hearthPlayer());
  if (p.playing && p.title) {
    console.log(`playing «${p.title}» after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    break;
  }
  await page.waitForTimeout(500);
  if (i === 299) console.log("not playing:", JSON.stringify(await page.evaluate(() => window.__hearthPlayer())));
}
if (addId) await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), addId);
await page.waitForTimeout(1500);
if (addId) console.log("album:", await page.locator("text=/Добавляется \\d+\\/\\d+/").first().textContent().catch(() => "—"));
await app.close();
