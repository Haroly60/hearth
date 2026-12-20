// «Оригинал не нашёлся»: the offer card, its answer, the setting. HEARTH_DATA = a COPY of the data dir with a listen
// item in «review» (candidate_json.fallback) for the track named. Usage: node scripts/offercheck.mjs <outDir> <query> <album> <track>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [dir, query, album, track] = process.argv.slice(2);
const out = path.resolve(dir);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-offer-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(40_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await nav("Поиск");
  await page.fill("#search-input", query);
  await page.locator(`main .group.cursor-pointer:has-text("${album}"):has(button[title^="Слушать целиком"])`).first().click();
  await page.waitForTimeout(1500);
  await shot("00-album");
  await page.waitForSelector("text=Слушать целиком");
  await page.locator(`main .group.cursor-default:has-text("${track}") button[title^="Слушать полностью"]`).first().click();
  await page.waitForSelector("[data-listen-offer]");
  await page.waitForTimeout(1500);
  await shot("01-offer");
  await page.locator("[data-listen-offer] button:has-text('Включить')").click();
  await page.waitForSelector("[data-listen-offer]", { state: "detached" });
  await page.waitForTimeout(2500);
  await shot("02-playing");
  console.log("bar:", (await page.evaluate(() => document.body.innerText.slice(-300))).replace(/\n/g, " | "));
  await nav("Настройки");
  await page.locator("text=Если оригинал не нашёлся").scrollIntoViewIfNeeded();
  await shot("03-settings");
} finally {
  await app.close();
}
