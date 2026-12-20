// Правая кнопка по альбому (карточка в Библиотеке, шапка альбома, «Недавно играло»): меню с «Удалить альбом».
// Ничего не удаляет. HEARTH_DATA=<copy> node scripts/albummenucheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "albummenu-shots");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-albummenu-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
page.on("dialog", (d) => d.dismiss());
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
const recent = page.locator("div.group.flex.h-14").first();
await recent.click({ button: "right" });
await page.waitForTimeout(300);
await shot("1-recent");
console.log("recent menu items:", await page.locator("div.fixed.z-50 button").allInnerTexts());
await page.keyboard.press("Escape");
await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
await page.waitForTimeout(800);
await page.locator("button", { hasText: "Альбомы" }).first().click();
await page.waitForTimeout(800);
await page.locator("div.group.min-w-0.cursor-pointer").nth(2).click({ button: "right" });
await page.waitForTimeout(300);
await shot("2-library-card");
console.log("card menu items:", await page.locator("div.fixed.z-50 button").allInnerTexts());
await page.locator("div.fixed.z-50 button", { hasText: "К альбому" }).click();
await page.waitForTimeout(800);
await page.locator("h1").first().click({ button: "right" });
await page.waitForTimeout(300);
await shot("3-album-header");
console.log("header menu items:", await page.locator("div.fixed.z-50 button").allInnerTexts());
await page.locator("div.fixed.z-50 button", { hasText: "Удалить альбом" }).click(); // confirm() is dismissed
await page.waitForTimeout(500);
console.log("still on album page:", await page.evaluate(() => window.__hearthNav.route?.page ?? null));
await app.close();
