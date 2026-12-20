// Round 25 (2026-12-06): «Поток» sphere in the middle of the window (queue open / closed), page position
// memory (scroll → album → back), search «×», Настройки → «Программа». Opens pages only, plays nothing.
// Usage: npm run build && HEARTH_DATA=<copy of the data dir> node scripts/round25check.mjs <outDir> [width height]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = path.resolve(process.argv[2] ?? "round25check");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r25-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
await page.waitForSelector("text=Недавно играло", { timeout: 90_000 });
try {
  const pid = app.process().pid;
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), process.argv[3] ?? "1440"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), process.argv[4] ?? "900"]);
  }
} catch {
  /* not niri */
}
const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
const shot = async (n, wait = 1200) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n);
};
const sphereCentre = () =>
  page.evaluate(() => {
    const el = [...document.querySelectorAll('[role="button"][aria-pressed]')].find((e) => e.querySelector("canvas"));
    const r = el.getBoundingClientRect();
    return { sphereX: Math.round(r.left + r.width / 2), pageMid: Math.round((() => { const m = document.querySelector("main").getBoundingClientRect(); return m.left + m.width / 2; })()) };
  });

for (const queue of [false, true]) {
  await page.evaluate((q) => localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: q })), queue);
  await page.reload();
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  await nav("Поток");
  await page.waitForTimeout(2500);
  console.log(`flow queue=${queue}`, await sphereCentre());
  await shot(`flow-queue${queue ? 1 : 0}`);
}

// page memory: library albums, scroll, open an album, back
await nav("Библиотека");
await page.locator("main button:has-text('Альбомы')").first().click();
await page.waitForTimeout(1500);
await page.evaluate(() => document.querySelector("main").scrollTo({ top: 1400 }));
await page.waitForTimeout(500);
const before = await page.evaluate(() => document.querySelector("main").scrollTop);
// a cover in the middle of the view; its top-left quarter (the play button sits bottom right)
const pt = await page.evaluate(() => {
  const m = document.querySelector("main").getBoundingClientRect();
  const img = [...document.querySelectorAll("main img")].find((i) => {
    const r = i.getBoundingClientRect();
    return r.width > 80 && r.top > m.top + 200 && r.bottom < m.bottom - 50;
  });
  const r = img.getBoundingClientRect();
  return { x: r.left + r.width * 0.25, y: r.top + r.height * 0.25 };
});
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(1500);
const opened = await page.evaluate(() => document.querySelector("main").scrollTop);
await page.locator('button[title="Назад"]').click();
await page.waitForTimeout(1500);
const after = await page.evaluate(() => document.querySelector("main").scrollTop);
console.log("memory: scrolled", before, "album page", opened, "back", after, "route", await page.evaluate(() => document.title));
await shot("library-back");

// search: query kept, «×» clears it
await nav("Поиск");
await page.fill("#search-input", "pharaoh");
await shot("search-x", 800);
await page.locator('button[title="Очистить"]').click();
console.log("search after ×:", JSON.stringify(await page.inputValue("#search-input")));

await nav("Настройки");
await page.waitForTimeout(800);
await page.locator("h2:has-text('Программа')").scrollIntoViewIfNeeded();
await shot("settings-program", 600);
if (process.env.AUTOSTART) {
  // writes the real autostart entry and removes it again
  const on = await page.evaluate(() => window.hearth.autostart.set(true));
  const f = path.join(os.homedir(), ".config", "autostart", "hearth.desktop");
  console.log("autostart on:", on, fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "(no file)");
  const off = await page.evaluate(() => window.hearth.autostart.set(false));
  console.log("autostart off:", off, fs.existsSync(f));
}
await app.close();
