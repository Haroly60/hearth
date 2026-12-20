// Главная: «Новые релизы» above «Недавно играло», the «Поток новинок» tile starts a wave of new tracks.
// HEARTH_DATA=<copy> node scripts/newwavecheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "newwave-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-newwave-"));
const app = await electron.launch({
  executablePath: electronBin,
  args: [`--user-data-dir=${profile}`, "--mute-audio", "."],
  env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" },
});
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
// the list of new releases is built in the background on a fresh data dir (~1 request per artist)
await page.waitForSelector("text=Поток новинок", { timeout: 240_000 });
await page.waitForTimeout(1500);
await shot("1-home");
const t0 = Date.now();
await page.locator("button[title^='Все новинки']").click();
let st = null;
for (let i = 0; i < 90; i++) {
  st = await page.evaluate(() => window.__hearthPlayer());
  if (st.queue) break;
  await page.waitForTimeout(2000);
  if (i % 10 === 9) await page.locator("button[title^='Все новинки']").click(); // the cache fills meanwhile
}
console.log("wave after", Math.round((Date.now() - t0) / 1000), "s", JSON.stringify(st));
await page.waitForTimeout(1500);
await shot("2-wave");
await app.close();
