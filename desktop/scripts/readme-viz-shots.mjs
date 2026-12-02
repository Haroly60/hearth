// README: «Сейчас играет» shots (circle, dots, lyrics) with «Фон из обложки», each in its own cover colour,
// in a smaller 1200×780 window (they sit side by side in the README). The dots shot catches the record a
// little turned: paused ~0.7 s after it starts spinning.
// Usage: npm run build && node scripts/readme-viz-shots.mjs <outDir>   (real library; audio muted)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "readme-viz");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-readme-viz-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const page = await app.firstWindow();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
try {
  const pid = app.process().pid;
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), "1200"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), "780"]);
  }
} catch {
  /* not niri */
}
await page.evaluate(() => {
  localStorage.setItem("hearth.theme.v1", JSON.stringify({ pref: "auto", manualAccent: "#c8a26b", coverAccent: true }));
  localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, npMode: "viz", vizStyle: "circle", vizScale: 0.5, coverBg: true }));
});
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
console.log("css size", await page.evaluate(() => [innerWidth, innerHeight]));

const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
async function play(title, artist) {
  await nav("Поиск");
  await page.fill("#search-input", `${title} ${artist}`);
  await page.waitForTimeout(400);
  await page.locator(".track-row", { hasText: title }).filter({ hasText: artist }).first().dblclick({ position: { x: 12, y: 18 } });
  await page.waitForTimeout(1200);
  for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowRight"); // into the song
}
const shot = async (n) => {
  await page.waitForTimeout(1800);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n);
};
const style = (label) => page.locator("button", { hasText: label }).first().click();

await play("Насекомое", "Прыгай Киска"); // green
await page.keyboard.press("v");
await style("Круг");
await shot("np-circle");
await page.keyboard.press("Escape");

await play("Я схожу с ума", "CUPSIZE"); // white cover: charcoal + theme accent
await page.keyboard.press("v");
await style("Точки");
await page.waitForTimeout(700);
await page.keyboard.press("Space"); // the record stops a little turned
await shot("np-dots");
await page.keyboard.press("Escape");

await play("в твоей голове", "хочуспать"); // blue
await page.keyboard.press("v");
await page.locator("button", { hasText: "Текст" }).first().click();
await shot("np-lyrics");
await app.close();
