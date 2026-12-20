// Partly downloaded albums from every way in: Главная («Недавно играло»), a library album, the artist page.
// HEARTH_DATA=<copy> node scripts/partialcheck.mjs <out> <library album id> <artist>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [outArg, albumId, artist] = process.argv.slice(2);
const out = path.resolve(outArg ?? "partial-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-partial-"));
const app = await electron.launch({
  executablePath: electronBin,
  args: [`--user-data-dir=${profile}`, "--mute-audio", "."],
  env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" },
});
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await page.waitForTimeout(1500);
await shot("1-home");

// a listened album in «Недавно играло» opens its page
const card = page.locator("div:has-text(\"Не в библиотеке\") > div > div.truncate.font-medium").first();
if (await card.count()) {
  await card.click();
  await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
  await shot("2-recent-open");
} else console.log("no listened album in «Недавно играло»");

await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), albumId);
await page.waitForSelector("text=весь альбом", { timeout: 30_000 }).catch(() => console.log("no «весь альбом» link"));
await shot("3-library-album");
const link = page.locator("text=весь альбом");
if (await link.count()) {
  await link.click();
  await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
  await page.waitForTimeout(800);
  await shot("4-whole-album");
}

await page.evaluate((name) => window.__hearthNav.go({ page: "artist", name }), artist);
await page.waitForSelector("text=Ещё у исполнителя", { timeout: 30_000 });
await page.locator("text=Ещё у исполнителя").scrollIntoViewIfNeeded();
await page.waitForTimeout(1500);
await shot("5-artist");
await app.close();
