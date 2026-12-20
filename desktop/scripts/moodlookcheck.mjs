// Round 45: «Спокойное» / «Энергичное» in «Поток», «Наборы» of the look.
// Usage: HEARTH_DATA=<COPY of the data dir> node scripts/moodlookcheck.mjs <outDir>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r45-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(40_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  const toast = () => page.locator(".bottom-24").innerText({ timeout: 25_000 }).then((x) => x.replace(/\n/g, " | "), () => "—");
  await page.waitForSelector("nav button");
  await wait(2500);
  await nav("Поток");
  for (const w of ["Спокойное", "Энергичное"]) {
    const t0 = Date.now();
    await page.locator(`[data-waves] button:has-text('${w}')`).click();
    await page.waitForSelector(`[data-waves] button[aria-pressed=true]:has-text('${w}')`);
    console.log(`${w}: ${Date.now() - t0} ms |`, await page.evaluate(() => JSON.parse(localStorage.getItem("hearth.player.v1")).context?.name));
    await wait(1500);
    await shot(`wave-${w}`);
  }
  await nav("Настройки");
  const looks = page.locator("[data-looks]");
  await looks.scrollIntoViewIfNeeded();
  const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--h-accent").trim());
  await page.locator("select:has(option[value=manual])").selectOption("manual");
  await page.locator("input[type=color]").fill("#e0405a");
  await wait(400);
  const mine = await accent();
  await looks.locator("input").fill("Красный");
  await looks.locator("form button").click();
  await looks.locator("button:has-text('Стандартный')").click();
  await wait(400);
  console.log("saved", mine, "→ standard", await accent(), "|", await toast());
  await looks.locator("button[title='Включить «Красный»']").click();
  await wait(400);
  console.log("back to the set:", await accent(), (await accent()) === mine);
  await shot("looks");
} finally {
  await app.close();
}
