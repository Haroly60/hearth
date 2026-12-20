// «Послушать альбом, не скачивая» / «Новые релизы» / «Только он»: screenshots of the new screens.
// Usage: HEARTH_DATA=<copy of the data dir> node scripts/listencheck.mjs <outDir>  (run `npm run build` first)
// Use a COPY of the data dir: listening fetches tracks into its «Поток» cache.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "listen-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-listen-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
const shot = async (name) => {
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log("shot", name);
};
await page.waitForSelector("text=Новые релизы", { timeout: 90_000 }).catch(() => console.log("no «Новые релизы» yet"));
await page.locator("text=Новые релизы").scrollIntoViewIfNeeded().catch(() => {});
await shot("01-home-new");
await page.locator('nav button:has-text("Поиск"), nav button[title="Поиск"]').first().click();
await page.fill("#search-input", "scally milano эмоции");
await page.waitForSelector("text=Альбомы в Deezer", { timeout: 30_000 });
await page.locator("text=Альбомы в Deezer").scrollIntoViewIfNeeded();
await shot("02-search-albums");
await page.locator("main .group.cursor-pointer:has-text('Эмоции')").first().click();
await page.waitForSelector("text=Слушать целиком", { timeout: 30_000 });
await shot("03-dzalbum");
await page.locator("button:has-text('Слушать целиком')").click();
const t0 = Date.now();
await page.waitForFunction(() => document.body.innerText.includes("Альбом: Эмоции") || !!document.querySelector("footer"), null, { timeout: 5000 }).catch(() => {});
await page.waitForSelector("text=загружается", { timeout: 20_000 }).catch(() => {});
await shot("04-dzalbum-loading");
// first track ready: the player bar shows its title
await page.waitForFunction(() => /Мысли О Тебе/i.test(document.querySelector("footer")?.textContent ?? document.body.innerText.slice(-400)), null, { timeout: 120_000 }).catch(() => console.log("first track not ready in 120 s"));
console.log("first track after", Math.round((Date.now() - t0) / 1000), "s");
await page.waitForTimeout(20_000);
await shot("05-dzalbum-playing");
const q = await page.evaluate(async () => (await fetch("http://127.0.0.1:47800/listen/prepare", { method: "POST" }).catch(() => null))?.status);
console.log("probe", q);
await page.locator("main button:has-text('Scally Milano')").first().click();
await page.waitForSelector("text=Ещё у исполнителя", { timeout: 30_000 }).catch(() => console.log("no releases section"));
await shot("06-artist-top");
await page.locator("text=Ещё у исполнителя").scrollIntoViewIfNeeded().catch(() => {});
await shot("07-artist-releases");
await app.close();
