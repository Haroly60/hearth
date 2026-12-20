// A not-downloaded album opened as a library album (player bar, queue, menu…) lands on its Deezer page.
// HEARTH_DATA=<copy> node scripts/awaycheck.mjs <out> <local album id>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [outArg, albumId] = process.argv.slice(2);
const out = path.resolve(outArg ?? "away-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-away-"));
const app = await electron.launch({
  executablePath: electronBin,
  args: [`--user-data-dir=${profile}`, "--mute-audio", "."],
  env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" },
});
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), albumId);
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
console.log("route:", JSON.stringify(await page.evaluate(() => window.__hearthNav.route ?? null)));
await page.screenshot({ path: path.join(out, "away.png") });
await page.evaluate(() => window.__hearthNav.goBack());
await page.waitForTimeout(500);
console.log("after back:", await page.evaluate(() => document.body.innerText.includes("Добрый") || document.body.innerText.includes("Недавно играло")));
await app.close();
