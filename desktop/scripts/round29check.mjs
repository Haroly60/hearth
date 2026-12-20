// Round 29: layout options that apply only where they mean something. Usage like layoutcheck.mjs.
// layout (sidebar items, «Любимое» chips, library tabs; STAGE=2/3 — Главная, Поток, плеер, исполнитель, статистика).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = path.resolve(process.argv[2] ?? "layoutcheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-layout-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 90_000 });
try {
  const { execFileSync } = await import("node:child_process");
  const pid = app.process().pid;
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), "1600"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), "1000"]);
  }
} catch {
  /* not niri */
}
await page.waitForTimeout(800);
const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
const shot = async (n, wait = 1000) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n);
};
await nav("Настройки");
await page.locator("button:has(h2:has-text('Расположение'))").click();
const col = (t) => page.locator("div.rounded-lg", { has: page.locator(`div.text-sm.font-medium:text-is('${t}')`) }).first();
const row = (t, label) => col(t).locator("div.rounded-md", { has: page.locator(`div.truncate.text-sm:text-is('${label}')`) }).first();
const fields = async (t, label) => (await row(t, label).locator("label > span:first-child, label > span").allInnerTexts()).filter(Boolean);
await row("Главная", "Новые релизы").locator('button[title="Настроить"]').click();
console.log("row view:", await fields("Главная", "Новые релизы"));
await row("Главная", "Новые релизы").locator("select").selectOption("grid");
console.log("grid view:", await fields("Главная", "Новые релизы"));
await row("Главная", "Топ исполнителей").locator('button[title="Настроить"]').click();
console.log("podium:", await fields("Главная", "Топ исполнителей"));
await row("Главная", "Топ исполнителей").scrollIntoViewIfNeeded();
await shot("home-opts", 400);
console.log("review ⚙ while visible:", await row("Боковая панель", "Проверить").locator('button[title="Настроить"]').count());
await row("Боковая панель", "Проверить").locator('button[title="Скрыть"]').click();
console.log("review ⚙ when hidden:", await row("Боковая панель", "Проверить").locator('button[title="Настроить"]').count());
// hide the «Плейлисты» filter button: «Открыто сначала» loses it
await row("Любимое: фильтры", "Плейлисты").locator('button[title="Скрыть"]').click();
await row("Боковая панель", "Любимое").locator('button[title="Настроить"]').click();
console.log("start filter choices:", await row("Боковая панель", "Любимое").locator("select option").allInnerTexts());
await row("Боковая панель", "Любимое").scrollIntoViewIfNeeded();
await shot("sidebar-opts", 400);
await app.close();
