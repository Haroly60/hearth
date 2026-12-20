// UI review screenshots (SPEC: before closing a UI stage). Usage: npm run shots [outDir]
// Builds the app, launches Electron via Playwright (Core starts as a sidecar against the real library),
// emulates two window sizes (full and half screen) and captures the main pages.
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "screenshots");
fs.mkdirSync(out, { recursive: true });
execSync("npx vite build --logLevel warn && node scripts/build-main.mjs", { stdio: "inherit" });

const electronBin = (await import("electron")).default;
// own profile dir: a Hearth already open would otherwise win the single-instance lock and we'd exit
const profile = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "hearth-shots-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

// The compositor (niri) decides the real window size, so wider layouts are emulated by zooming out:
// CSS width = window width / zoom.
async function viewport(cssWidth) {
  await app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows()[0];
    const real = win.getContentBounds().width;
    win.webContents.setZoomFactor(Math.min(1, real / w));
  }, cssWidth);
  await page.waitForTimeout(500);
}

async function shot(name) {
  await page.waitForTimeout(700); // covers, fonts
  // with zoom < 1 only the window's real area has content; clip to it
  const { width, height } = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds());
  await page.screenshot({ path: path.join(out, `${name}.png`), clip: { x: 0, y: 0, width, height } });
  console.log("shot", name);
}

const nav = async (label) => {
  // compact sidebar (narrow windows) has icon buttons with a title instead of text
  await page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
  await page.waitForTimeout(300);
};

await viewport(1600);
await shot("01-home");
await nav("Библиотека");
await shot("02-library-tracks");
// play something so the player bar / queue / now playing have content, then pause
await page.locator(".track-row").nth(2).click({ position: { x: 12, y: 18 } });
await page.waitForTimeout(1500);
await page.keyboard.press("Space");
await shot("03-library-playing");
await page.locator("main button", { hasText: "Альбомы" }).first().click();
await shot("04-library-albums");
await page.locator("main button", { hasText: "Исполнители" }).first().click();
await shot("04b-library-artists");
await page.locator("main button", { hasText: "Альбомы" }).first().click();
await page.locator("main .group.cursor-pointer").first().click();
await shot("05-album");
await page.locator("main .track-row button.hover\\:underline").first().click().catch(() => {});
await shot("06-artist");
await page.locator("main button", { hasText: "Фильтр" }).first().click().catch(() => {});
await page.waitForTimeout(300);
await shot("06b-artist-filter");
await page.keyboard.press("Escape");
await nav("Проверить");
await shot("07-review");
await nav("Поиск");
await page.locator("#search-input").fill("Пули");
await page.waitForTimeout(500);
await page.locator("main button", { hasText: "Найти «Пули»" }).first().click().catch(() => {});
await page.waitForTimeout(4000);
await shot("07a-search-picker");
await nav("Поток");
await page.waitForTimeout(1500);
await shot("07c-flow");
await page.locator(`main button[title="Слушать «Поток»"]`).first().click();
await page.waitForTimeout(3000);
console.log("queue after flow:", await page.evaluate(() => document.querySelectorAll("aside .truncate, [data-queue] *").length));
await shot("07d-flow-playing");
await page.keyboard.press("Space");
await nav("Статистика");
await page.locator("main button", { hasText: "Всё время" }).first().click();
await shot("07b-stats");
await nav("Настройки");
await shot("08-settings");
await page.keyboard.press("v");
await shot("09-now-playing");
await page.keyboard.press("Escape");
await nav("Главная");
await viewport(900);
await shot("10-home-half");
await nav("Библиотека");
await shot("11-library-half");

await app.close();
console.log("saved to", out);
