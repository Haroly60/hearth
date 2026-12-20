// Караоке листается колёсиком (и возвращается к текущей строке); «скачать» у трека не скачанного альбома.
// HEARTH_DATA=<copy> node scripts/lyricwheelcheck.mjs <out> <deezer album id> "<title> <artist>"
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [outArg, albumArg, query] = process.argv.slice(2);
const out = path.resolve(outArg ?? "lyricwheel-shots");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-lyricwheel-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), Number(albumArg));
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
const row = page.locator("div.group.grid").nth(3);
await row.hover();
await page.waitForTimeout(300);
await shot("1-album-hover");
console.log("download buttons:", await page.locator("button", { hasText: "добавить" }).count());

// SNAP=0: Настройки → «Возвращать текст к текущей строке» off — the scrolled text must stay
await page.evaluate((snap) => localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, npMode: "lyrics", coverBg: true, lyricsSnap: snap })), process.env.SNAP !== "0");
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await page.locator('nav button:has-text("Поиск"), nav button[title="Поиск"]').first().click();
await page.fill("#search-input", query);
await page.waitForTimeout(800);
await page.locator(".track-row").first().click({ position: { x: 12, y: 18 } });
await page.waitForTimeout(1500);
for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
await page.keyboard.press("v");
await page.locator("button", { hasText: "Текст" }).first().click();
await page.waitForTimeout(2500);
await shot("2-lyrics");
const box = page.locator("[data-line]").first().locator("xpath=../..");
const bb = await box.boundingBox();
await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
for (let i = 0; i < 6; i++) {
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(60);
}
await page.waitForTimeout(500);
await shot("3-wheeled-down");
console.log("back button:", await page.locator("button", { hasText: "К текущей строке" }).count());
await page.waitForTimeout(4500);
await shot("4-returned");
console.log("back button after 4.5 s:", await page.locator("button", { hasText: "К текущей строке" }).count());
await app.close();
