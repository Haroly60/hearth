// SoundCloud set page, «загружается…» in the player bar, a 30 s preview in the bar.
// HEARTH_DATA=<copy> node scripts/round2check.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "round2-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r2-"));
const app = await electron.launch({
  executablePath: electronBin,
  args: [`--user-data-dir=${profile}`, "--mute-audio", "."],
  env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" },
});
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
const st = () => page.evaluate(() => window.__hearthPlayer());
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

// 1. search shows SoundCloud sets
await page.locator("text=Поиск").first().click();
await page.keyboard.type("wenaro 27mix");
await page.waitForSelector("text=Альбомы и сеты на SoundCloud", { timeout: 30_000 });
await shot("1-search");

// 2. the set page; start listening from track 3 → the bar shows «загружается…»
await page.evaluate(() => window.__hearthNav.go({ page: "dzalbum", id: 2279333312, sc: true }));
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
await shot("2-set");
await page.locator("button[title='Слушать с этого трека']").nth(2).click();
await page.waitForTimeout(1500);
await shot("3-loading");
const t0 = Date.now();
for (let i = 0; i < 40 && !(await st()).queue; i++) await page.waitForTimeout(1000);
console.log("set track playing after", Math.round((Date.now() - t0) / 1000), "s", JSON.stringify(await st()));
await page.waitForTimeout(1500);
await shot("4-playing");

// 3. a Deezer single: the 30 s preview shows in the bar
await page.evaluate(() => window.__hearthNav.go({ page: "dzalbum", id: 699096611 }));
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
await page.locator("button[title='Отрывок 30 с']").first().click();
await page.waitForTimeout(2500);
await shot("5-preview");
await app.close();
