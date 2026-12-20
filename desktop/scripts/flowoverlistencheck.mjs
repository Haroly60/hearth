// 1) «Поток» turned on while an album track loads: the bar shows the wave's track, not «загружается…».
// 2) Pharaoh's discography has «10:13». HEARTH_DATA=<copy> node scripts/flowoverlistencheck.mjs <out> <album not in the library>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [outArg, albumArg] = process.argv.slice(2);
const out = path.resolve(outArg ?? "flow-shots");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-flowover-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), Number(albumArg));
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
await page.locator("div.group.grid").nth(3).click({ position: { x: 200, y: 10 } });
await page.waitForSelector("text=загружается…", { timeout: 10_000 });
console.log("loading shown");
await page.evaluate(() => window.__hearthNav.go({ page: "flow" }));
await page.waitForTimeout(300);
await page.locator('[aria-label*="«Поток»"]:not([aria-label^="Остановить"])').first().click({ timeout: 5000 });
await page.waitForTimeout(6000);
const p = await page.evaluate(() => window.__hearthPlayer());
console.log("player:", p.ctx?.source, p.title, "playing", p.playing);
console.log("bar still says загружается:", await page.locator("text=загружается…").count());
await page.screenshot({ path: path.join(out, "1-flow.png") });
await page.evaluate(() => window.__hearthNav.go({ page: "artist", name: "Pharaoh" }));
await page.waitForTimeout(6000);
for (const t of ["10:13", "PHREQUENCY", "PHILARMONIA"]) console.log(t, await page.locator(`text="${t}"`).count());
await page.screenshot({ path: path.join(out, "2-artist.png"), fullPage: true });
await app.close();
