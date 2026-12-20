// Round 28: «Скрыть: не этого исполнителя» on the drowsyy page (Deezer namesake albums). Usage like layoutcheck.mjs.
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
const CORE = await page.evaluate(() => window.hearth?.coreUrl ?? "http://127.0.0.1:47800");
const rel = () => page.evaluate(async (c) => (await (await fetch(`${c}/artists/drowsyy/releases`)).json()).map((a) => `${a.title}${a.hidden ? " [hidden]" : ""}`), CORE);
console.log("before:", (await rel()).slice(0, 6).join(" | "));
await nav("Библиотека");
await page.locator("main button:has-text('Исполнители')").first().click();
await page.waitForTimeout(800);
const filter = page.locator("main input").first();
if (await filter.count()) await filter.fill("drowsyy");
await page.waitForTimeout(800);
await shot("artists", 300);
await page.locator("main").getByText("drowsyy", { exact: true }).first().click();
await page.locator("text=Ещё у исполнителя").scrollIntoViewIfNeeded({ timeout: 30_000 });
await page.evaluate(() => document.querySelector("main").scrollBy({ top: -40 }));
const card = page.locator("main .group.cursor-pointer", { hasText: "Sodden Superstar" }).first();
await card.hover();
await shot("hover", 600);
await card.locator('button[title^="Скрыть"]').click();
await page.waitForTimeout(2500);
console.log("after:", (await rel()).filter((x) => x.includes("hidden")).join(" | "));
await page.locator("text=Ещё у исполнителя").scrollIntoViewIfNeeded();
await page.locator("button:has-text('Скрытые')").click();
await page.locator("button:has-text('Скрыть список')").scrollIntoViewIfNeeded();
await shot("hidden-list", 800);
const nr = await page.evaluate(async (c) => (await (await fetch(`${c}/releases/new`)).json()).items.map((a) => a.title), CORE);
console.log("new releases has Sodden:", nr.includes("Sodden Superstar"));
// show it again
await page.locator("main .group.cursor-pointer", { hasText: "Sodden Superstar" }).first().locator('button[title^="Вернуть"]').click();
await page.waitForTimeout(2000);
console.log("restored:", (await rel()).filter((x) => x.includes("hidden")).length === 0);
await app.close();
