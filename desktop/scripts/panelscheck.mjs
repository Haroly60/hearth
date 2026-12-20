// «Расположение» by parts of the app, hidden wave settings on «Поток», the two layouts of «Текст» (2026-12-07).
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir> node scripts/panelscheck.mjs <outDir> [w h]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const [W, H] = [process.argv[3] ?? "1700", process.argv[4] ?? "1000"];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-panels-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button");
  try {
    const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === app.process().pid);
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), W]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), H]);
  } catch {
    /* not niri */
  }
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  const controls = () => page.evaluate(() => ({ panel: document.querySelectorAll("[data-flow-panel]").length, waves: document.querySelectorAll("[data-waves]").length }));
  const settings = async () => {
    await page.locator("button:has-text('Настройки'), button[title='Настройки']").first().click();
    await page.waitForTimeout(500);
    if (!(await page.locator("[data-panel]").count())) await page.locator("main button:has-text('Расположение')").first().click();
    await page.waitForSelector("[data-panel]");
  };

  await nav("Поток");
  await page.waitForTimeout(2500);
  console.log("flow:", await controls());
  await page.locator("[data-waves] button:has-text('Под меня')").click(); // something has to play for «Текст»
  await page.waitForSelector("button[title=Текст]:not([disabled])");
  await page.waitForTimeout(1500);
  await shot("1-flow");
  await page.locator("main button:has-text('Вид')").last().click();
  await shot("2-flow-look");
  await page.locator("button:has-text('Скрыть настройки')").click();
  await page.waitForTimeout(600);
  console.log("hidden:", await controls());
  await shot("3-flow-hidden");
  await page.locator("button:has-text('Вернуть')").last().click();
  console.log("returned by the note:", await controls());
  await page.locator("main button:has-text('Вид')").last().click();
  await page.locator("button:has-text('Скрыть настройки')").click();

  await settings();
  console.log("panels:", await page.locator("[data-panel]").evaluateAll((a) => a.map((x) => x.dataset.panel)));
  await page.locator("[data-panel='Главная']").scrollIntoViewIfNeeded();
  await page.locator("[data-panel='Главная']").evaluate((e) => e.scrollIntoView());
  await shot("4-editor");
  const flow = page.locator("[data-zone=flow]");
  await flow.locator("button[title=Настроить]").first().click();
  await flow.locator("summary:has-text('Запас')").click();
  await flow.evaluate((e) => e.scrollIntoView());
  await page.waitForTimeout(700);
  await shot("5-editor-flow");
  await flow.locator("label:has-text('Показывать настройки на странице') input").check();
  await flow.locator("label:has-text('Кнопки волн') input").uncheck();
  await flow.locator("label:has-text('«Вид» и') input").uncheck();
  await nav("Поток");
  await page.waitForTimeout(1500);
  console.log("only the slider:", await controls());
  await shot("6-flow-slider-only");

  const lyr = page.locator("button[title=Текст]");
  const box = () => page.evaluate(() => { const r = document.querySelector("[data-lyrics-page]").getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width), innerWidth]; });
  await lyr.click();
  await page.waitForTimeout(3500);
  console.log("lyrics, default [left, width, window]:", await box());
  await shot("7-lyrics-wide");
  await page.keyboard.press("Escape");
  await settings();
  const win = page.locator("[data-panel='Плеер']");
  await win.locator("[data-cell=lyrics] button[title=Настроить]").click();
  await win.locator("label:has-text('Обложка и строки') select").selectOption("center");
  await win.evaluate((e) => e.scrollIntoView());
  await shot("8-editor-player");
  await lyr.click();
  await page.waitForTimeout(2500);
  console.log("lyrics, centre:", await box());
  await shot("9-lyrics-center");
} finally {
  await app.close();
}
