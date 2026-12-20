// Round 31: folding Settings sections, all liked tracks on Home. Usage like layoutcheck.mjs.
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
await page.evaluate(() => {
  localStorage.setItem("hearth.layout.v1", JSON.stringify({ zones: { home: [{ id: "liked-tracks", opts: { view: "list", count: 3 } }, { id: "fav-albums" }, { id: "fav-artists" }] }, known: {} }));
});
await page.reload();
await page.waitForSelector("text=Любимые треки", { timeout: 60_000 });
await shot("home-liked", 1500);
const toggle = page.locator("main button:has-text('Показать все')").first();
console.log("toggle:", (await toggle.count()) ? await toggle.innerText() : "none");
await nav("Настройки");
await shot("settings", 800);
await page.locator("button:has(h2:text-is('Синхронизация'))").click();
await page.locator("button:has(h2:text-is('Оформление'))").click();
await shot("settings-folded", 500);
await page.reload();
await page.waitForSelector("text=Любимые треки", { timeout: 60_000 });
await nav("Настройки");
await shot("settings-after-reload", 800);
await app.close();
