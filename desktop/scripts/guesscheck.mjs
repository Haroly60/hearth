// «Возможно, ты искал» and «Добавления» with the sources that did not answer: screenshots.
// Usage: HEARTH_DATA=<scratch data dir> node scripts/guesscheck.mjs <outDir> "<misremembered query>"
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [, , dir = "guess-shots", query = "платина - на красном (Диана)"] = process.argv;
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a scratch data dir");
const out = path.resolve(dir);
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-guess-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.locator('nav button:has-text("Поиск"), nav button[title="Поиск"]').first().click({ timeout: 60_000 });
  await page.fill("#search-input", query);
  await page.waitForSelector("[data-guess]", { timeout: 30_000 });
  console.log("guess:", (await page.locator("[data-guess]").innerText()).replace(/\s+/g, " "));
  await page.screenshot({ path: path.join(out, "guess.png") });
  await page.locator("button", { hasText: "Добавления" }).first().click();
  await page.waitForSelector("[data-adds]", { timeout: 10_000 }).catch(() => {});
  for (const t of await page.locator("[data-adds]").allInnerTexts()) console.log("adds:", t.replace(/\s+/g, " "));
  await page.screenshot({ path: path.join(out, "adds.png") });
} finally {
  await app.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
