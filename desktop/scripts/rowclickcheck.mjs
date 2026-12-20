// Не скачанный альбом: клик по строке = полный трек, «отрывок» — отдельная кнопка; иконка караоке.
// HEARTH_DATA=<copy> node scripts/rowclickcheck.mjs <out> <deezer album id>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [outArg, albumArg] = process.argv.slice(2);
const out = path.resolve(outArg ?? "rowclick-shots");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-rowclick-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), Number(albumArg ?? 44301501));
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
const row = page.locator("div.group.grid").nth(6);
await row.hover();
await page.waitForTimeout(300);
await shot("1-hover");
await row.locator("button", { hasText: "отрывок" }).click();
await page.waitForTimeout(1500);
console.log("preview", JSON.stringify(await page.evaluate(() => window.__hearthPlayer())));
await shot("2-preview");
await page.locator("div.group.grid").nth(2).locator("div.min-w-0").click();
for (let i = 0; i < 40; i++) {
  const st = await page.evaluate(() => window.__hearthPlayer());
  if (st.queue) break;
  await page.waitForTimeout(1500);
}
console.log("full", JSON.stringify(await page.evaluate(() => window.__hearthPlayer())));
await page.waitForTimeout(800);
await shot("3-full");
const bar = await page.locator("button[title*='аоке'], button[title*='екст']").first().boundingBox().catch(() => null);
if (bar) await page.screenshot({ path: path.join(out, "4-mic.png"), clip: { x: bar.x - 60, y: bar.y - 10, width: 160, height: bar.height + 20 } });
await app.close();
