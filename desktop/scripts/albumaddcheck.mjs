// «Добавляется X/Y» never counts more than the album's tracks: «скачать» one, then «Добавить альбом», clicked again.
// Downloads for real: run only on a data copy with its own (empty) library. HEARTH_DATA=<copy> node scripts/albumaddcheck.mjs <out> <deezer album id>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [outArg, albumArg] = process.argv.slice(2);
const out = path.resolve(outArg ?? "albumadd-shots");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-albumadd-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), Number(albumArg));
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
const total = await page.locator("div.group.grid").count();
const row = page.locator("div.group.grid").filter({ has: page.locator("button", { hasText: "добавить" }) }).first();
await row.hover();
await row.locator("button", { hasText: "добавить" }).click();
await page.waitForTimeout(1500);
await page.locator("button", { hasText: /Добавить (альбом|недостающие)/ }).first().click();
await page.waitForTimeout(3000);
let max = 0;
for (let i = 0; i < 120; i++) {
  const txt = await page.locator("text=/Добавляется \\d+\\/\\d+/").first().textContent({ timeout: 500 }).catch(() => null);
  if (txt) {
    const [, a, b] = txt.match(/(\d+)\/(\d+)/);
    max = Math.max(max, Number(b));
    if (i % 10 === 0) console.log(txt);
  } else if (i > 5) break;
  await page.waitForTimeout(3000);
}
await page.screenshot({ path: path.join(out, "done.png") });
console.log(`tracks ${total}, max counter total ${max}`);
await app.close();
