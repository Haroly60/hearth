// README shots 2–5 (owner, 2026-12-04), each in its own cover colour, window 1440×900 like the rest:
//   np-lyrics — karaoke, white cover, no cover background
//   flow      — «Поток» tab, sidebar folded, slightly purple cover (Kai Angel «Madam»), «Знакомое ↔ Новое» at 15 %
//   np-dots   — «Точки» with the record, blue cover, no cover background
//   np-circle — «Круг», bars height 0.7, no record, with cover background: a sunset, pink to violet (Lxner, WENARO «Звёзды»,
//               owner 2026-12-21: nicer colours)
// ONLY=np-circle (any name): just that shot. HEARTH_DATA=<copy>: its played tracks must be real files, not links
// Usage: npm run build && node scripts/readme-viz-shots.mjs <outDir>   (real library; audio muted; play events swallowed)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "readme-viz");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-readme-viz-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
try {
  const pid = app.process().pid;
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), "1440"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), "900"]);
  }
} catch {
  /* not niri */
}

/** fresh UI settings for a shot (reload; the queue is restored, nothing plays) */
async function setup(ui) {
  await page.evaluate((ui) => {
    localStorage.setItem("hearth.theme.v1", JSON.stringify({ pref: "auto", manualAccent: "#c8a26b", coverAccent: true }));
    const { vizDisk, ...rest } = { vizDisk: true, ...ui }; // «vizDisk» before 2026-12-07: «vizCover» now
    localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, npMode: "viz", vizStyle: "circle", vizScale: 0.5, coverBg: true, vizCover: vizDisk ? "disk" : "round", ...rest }));
    // an interface of its own: «Базовый» would put its visualizer back (and say so in a toast)
    localStorage.setItem("hearth.look.active", "readme");
    localStorage.setItem("hearth.flow", JSON.stringify({ novelty: 0.15, onlyLiked: false, autoWave: true }));
  }, ui);
  await page.reload();
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
}
const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
async function play(title, artist, intoSec = 45) {
  await nav("Поиск");
  await page.fill("#search-input", `${title} ${artist}`);
  await page.waitForTimeout(500);
  await page.locator(".track-row", { hasText: title }).filter({ hasText: artist }).first().click({ position: { x: 12, y: 18 } });
  await page.waitForTimeout(1500);
  for (let i = 0; i < Math.round(intoSec / 5); i++) await page.keyboard.press("ArrowRight");
}
const shot = async (n, wait = 2000) => {
  await page.waitForTimeout(wait);
  for (const b of await page.locator('[data-toast] button[title="Закрыть"]').all()) await b.click().catch(() => {}); // toasts
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n);
};
// the look is in the «Вид» panel
const look = async (act) => {
  await page.locator("[data-np-bar] button", { hasText: "Вид" }).last().click();
  await act(page.locator("[data-viz-look]"));
  await page.locator("[data-np-bar] button", { hasText: "Вид" }).last().click();
};
const style = (label) => look((l) => l.locator('[aria-label="Стиль визуализатора"] button', { hasText: label }).click());

const only = process.env.ONLY;
const want = (n) => !only || only.split(",").includes(n);

// 2. karaoke — white cover, no cover background
if (want("np-lyrics")) {
await setup({ npMode: "lyrics", coverBg: false });
await play("Я схожу с ума", "CUPSIZE", 50);
await page.keyboard.press("v");
await page.locator("button", { hasText: "Текст" }).first().click();
await shot("np-lyrics", 2500);
await page.keyboard.press("Escape");
}

// 3. «Поток» — slightly purple cover, 15 % new, sidebar folded
if (want("flow")) {
await setup({ sidebarCompact: true });
await play("Madam", "Kai Angel");
await page.keyboard.press("Space");
await nav("Поток");
await page.waitForSelector("canvas");
await page.mouse.move(5, 450);
await shot("flow", 4000);
}

// 4. «Точки» with the record — blue cover, no cover background
if (want("np-dots")) {
await setup({ vizStyle: "dots", vizDisk: true, coverBg: false });
await play("в твоей голове", "хочуспать");
await page.keyboard.press("v");
await style("Точки");
await page.mouse.move(700, 450);
await shot("np-dots", 2500);
await page.keyboard.press("Escape");
}

// 5. «Круг», bars at 70 %, no record, cover background — a sunset
if (want("np-circle")) {
await setup({ vizStyle: "circle", vizScale: 0.7, vizDisk: false, coverBg: true });
await play("Звёзды", "Lxner");
await page.keyboard.press("v");
await style("Круг");
await page.mouse.move(700, 450);
await shot("np-circle", 2500);
}
await app.close();
