// Interface scale check (task 2.1): Ctrl+= / Ctrl+- through the real key path, screenshots at the edges.
// Usage: node scripts/zoomcheck.mjs <outDir>   (needs a fresh `npm run build`)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "zoomcheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-zoom-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
const zoom = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
// Playwright's keyboard bypasses before-input-event; sendInputEvent goes the native way
const ctrl = (keyCode) =>
  app.evaluate(({ BrowserWindow }, k) => BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: "keyDown", keyCode: k, modifiers: ["control"] }), keyCode);
const shot = async (n) => {
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n, "zoom", (await zoom()).toFixed(2), "css width", await page.evaluate(() => innerWidth));
};
for (let i = 0; i < 8; i++) await ctrl("=");
await shot("150-home");
await page.locator(".track-row, main .group.cursor-pointer").first().waitFor({ timeout: 5000 }).catch(() => {});
await page.locator("nav button:has-text('Библиотека'), nav button[title='Библиотека']").first().click();
await page.locator(".track-row").nth(1).click({ position: { x: 12, y: 18 } });
await page.waitForTimeout(1200);
await page.keyboard.press("Space");
await shot("150-library-playing");
await page.keyboard.press("v");
await shot("150-nowplaying");
await page.keyboard.press("Escape");
await page.keyboard.press("q");
await shot("150-queue");
await page.keyboard.press("q");
for (let i = 0; i < 8; i++) await ctrl("-");
await shot("80-library");
await page.keyboard.press("v");
await shot("80-nowplaying");
await page.keyboard.press("Escape");
await ctrl("0");
console.log("after Ctrl+0:", await zoom());
await app.close();
