// Главная: arrows on the card rows (only «Дальше» at the start, both in the middle, only «Назад» at the end),
// ▶ on a new release on hover. HEARTH_DATA=<copy> node scripts/rowcheck.mjs <out>
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "row-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-row-"));
const app = await electron.launch({
  executablePath: electronBin,
  args: [`--user-data-dir=${profile}`, "--mute-audio", "."],
  env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" },
});
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
try { // wide enough for «Добавленные альбомы» (niri: floating + size, as readme-shots)
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === app.process().pid);
  if (w && !w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
  if (w) for (const [k, v] of [["width", 1440], ["height", 900]]) execFileSync("niri", ["msg", "action", `set-window-${k}`, "--id", String(w.id), String(v)]);
} catch (e) {
  console.log("niri sizing skipped:", e.message);
}
await page.evaluate(() => localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false })));
await page.reload();
await page.waitForSelector("text=Поток новинок", { timeout: 240_000 });
await page.waitForTimeout(1500);
const arrows = async (i) => ({
  b: await page.locator("button[title='Листать назад']").count(),
  n: await page.locator("button[title='Листать дальше']").count(),
});
console.log("start", await arrows(0));
await shot("1-start");
const card = page.locator("button[title^='Слушать целиком']").first();
await card.locator("..").hover();
await page.waitForTimeout(400);
await shot("2-hover");
const next = page.locator("button[title='Листать дальше']").first();
await next.click();
await page.waitForTimeout(800);
console.log("moved", await arrows(0));
await shot("3-moved");
for (let i = 0; i < 40 && (await page.locator("button[title='Листать дальше']").count()) >= 1; i++) {
  await page.locator("button[title='Листать дальше']").first().click();
  await page.waitForTimeout(600);
}
console.log("end", await arrows(0));
await shot("4-end");
await card.click();
await page.waitForTimeout(8000);
console.log(JSON.stringify(await page.evaluate(() => window.__hearthPlayer())));
await shot("5-played");
await app.close();
