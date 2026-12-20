// Now-playing header + sliders under fractional scaling (Windows 125 % × interface zoom), row click → play,
// page change folds now playing. Usage: node scripts/npcheck.mjs <outDir> (needs `npm run build`)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "npcheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-np-"));
const app = await electron.launch({
  executablePath: electronBin,
  args: [`--user-data-dir=${profile}`, "--force-device-scale-factor=1.25", "--mute-audio", "."],
  env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" },
});
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await page.evaluate(() => window.hearth.zoom.set(1.2));
const shot = async (n, clip) => {
  await page.waitForTimeout(700);
  // Electron's own capture: Playwright crops the page under --force-device-scale-factor
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  fs.writeFileSync(path.join(out, `${n}.png`), Buffer.from(png, "base64"));
  console.log("shot", n);
};
await page.locator("nav button:has-text('Библиотека'), nav button[title='Библиотека']").first().click();
// empty space of the row, right of the title: plays after the double-click window
const row = page.locator(".track-row").nth(1);
const box = await row.boundingBox();
await page.mouse.click(box.x + box.width * 0.38, box.y + box.height / 2);
await page.waitForTimeout(1500);
console.log("playing after row click:", await page.evaluate(() => document.querySelector("[title='Пауза']") !== null));
const H = await page.evaluate(() => innerHeight);
const W = await page.evaluate(() => innerWidth);
await page.locator(".hslider").first().hover();
await shot("bar"); console.log("css size", W, H);
await page.keyboard.press("v");
const look = async (group, label) => {
  const view = page.locator("[data-np-bar] button", { hasText: "Вид" }).last();
  await view.click();
  await page.locator(`[aria-label="${group}"] button`, { hasText: label }).click();
  await view.click();
};
for (const st of ["Круг", "Точки", "Туман"]) {
  await look("Стиль визуализатора", st);
  await shot(`np-${st}`);
}
await look("Стиль визуализатора", "Круг");
await look("Обложка в центре", "Круг");
await shot("np-circle-plain");
await look("Обложка в центре", "Диск");
// player bar artist link → now playing must fold
await page.locator("footer button.hover\\:underline, .grid.h-\\[84px\\] button.hover\\:underline").first().click();
await page.waitForTimeout(500);
console.log("now playing open after artist link:", await page.evaluate(() => !!document.querySelector(".absolute.inset-0.z-30")));
await shot("after-artist");
await page.keyboard.press("Space");
await app.close();
