// Search keeps its query after visiting an album; library tracks on an album page have «найти заново».
// Clicks it (a real search + download): run only on a data copy with its own library.
// HEARTH_DATA=<copy> node scripts/researchcheck.mjs <out> <deezer album id with library tracks>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [outArg, albumArg] = process.argv.slice(2);
const out = path.resolve(outArg ?? "research-shots");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-research-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await page.evaluate(() => window.__hearthNav.go({ page: "search" }));
await page.fill("#search-input", "villian");
await page.waitForTimeout(1500);
await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), Number(albumArg));
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
await page.evaluate(() => window.__hearthNav.goBack());
await page.waitForTimeout(800);
console.log("query after back:", JSON.stringify(await page.inputValue("#search-input")));
await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
await page.evaluate(() => window.__hearthNav.go({ page: "search" }));
await page.waitForTimeout(500);
console.log("query via sidebar:", JSON.stringify(await page.inputValue("#search-input")));
await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), Number(albumArg));
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
const btn = 'button[aria-label="Найти другую версию"]';
console.log("rows with «найти заново»:", await page.locator(btn).count());
const row = page.locator("div.group.grid").nth(1); // a fixed row: once clicked, its button goes away
await row.hover();
await page.screenshot({ path: path.join(out, "1-hover.png") });
await row.locator(btn).click();
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(2000);
  const txt = await row.innerText();
  if (i % 5 === 0) console.log(txt.replace(/\n/g, " | "));
  if (txt.includes("проверено")) break;
}
await page.screenshot({ path: path.join(out, "2-after.png") });
await app.close();
