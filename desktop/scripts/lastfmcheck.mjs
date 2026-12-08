// «Поток» → «Подробности» → Last.fm: a quiet line, the form, a wrong key (asks Last.fm for real), and «Удержание» in «Статистика».
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir> node scripts/lastfmcheck.mjs <outDir>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-lastfm-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.waitForSelector("nav button");
  await page.waitForTimeout(1500);
  const nav = (n) => page.locator(`nav button:has-text("${n}"), nav button[title="${n}"]`).first().click();
  await nav("Поток");
  await page.getByRole("button", { name: /Подробности/ }).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, "1-line.png") });
  await page.locator("[data-lastfm] button", { hasText: "Подключить" }).click();
  await page.fill("[data-lastfm] input", "0".repeat(32));
  await page.screenshot({ path: path.join(out, "2-form.png") });
  await page.locator("[data-lastfm] button", { hasText: "Готово" }).click();
  await page.waitForSelector("[data-lastfm] .text-danger");
  console.log("wrong key:", await page.locator("[data-lastfm] .text-danger").innerText());
  await page.screenshot({ path: path.join(out, "3-wrong.png") });
  await nav("Настройки");
  await page.locator("[data-lastfm] button", { hasText: "Подключить" }).click();
  await page.locator("[data-lastfm]").scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, "5-settings.png") });
  await nav("Статистика");
  await page.waitForSelector("text=Удержание");
  console.log("retention:", (await page.locator("div", { hasText: /^Удержание/ }).last().innerText()).replace(/\n/g, " "));
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, "4-stats.png") });
} finally {
  await app.close();
}
