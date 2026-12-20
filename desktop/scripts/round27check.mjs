// Round 27: distinct sidebar icons, folded «Расположение», «Автообновление». Usage like layoutcheck.mjs.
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
  localStorage.setItem("hearth.layout.v1", JSON.stringify({ zones: { sidebar: [
    { id: "home" }, { id: "search" }, { id: "flow" }, { id: "lib-artists" }, { id: "lib-albums" }, { id: "lib-playlists" }, { id: "library" }, { id: "stats" }, { id: "review" }, { id: "favorites" },
  ] }, known: {} }));
});
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await nav("Настройки");
await page.locator("h2:has-text('Программа')").scrollIntoViewIfNeeded();
await page.evaluate(() => document.querySelector("main").scrollBy({ top: -200 }));
await shot("settings-folded");
await page.locator("button:has(h2:has-text('Расположение'))").click();
await shot("settings-open", 500);
await page.locator("text=Автообновление").scrollIntoViewIfNeeded();
await shot("autoupdate", 400);
await page.locator("div:has(> div > div:text-is('Автообновление')) > button").last().click();
console.log("stored:", await page.evaluate(() => localStorage.getItem("hearth.autoupdate.v1")));
await app.close();
