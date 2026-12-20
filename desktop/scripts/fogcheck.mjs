// «Туман» + top bar check (2026-12-03): screenshots of «Туман» on a warm / cold cover, the «Вид» popover,
// the auto-hidden bar; cost of «Туман» vs «Точки». Usage: npm run build && node scripts/fogcheck.mjs <outDir>
// (was: visualizer check 2026-12-02 round): screenshots of the record + «Фон из обложки» + «Точки» on a warm,
// a cold and a white cover, and the cost: renderer/GPU CPU %, memory, draw ms per frame.
// Usage: npm run build && node scripts/vizcheck.mjs <outDir>   (real library; audio muted)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "vizcheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-viz-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
try {
  const pid = app.process().pid;
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), "1920"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), "1080"]);
  }
} catch {
  /* not niri */
}
await page.evaluate(() => localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, npMode: "viz", vizStyle: "circle", vizScale: 0.5, coverBg: true })));
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
async function play(title, artist) {
  await nav("Поиск");
  await page.fill("#search-input", `${title} ${artist}`);
  await page.waitForTimeout(400);
  await page.locator(".track-row", { hasText: title }).filter({ hasText: artist }).first().click({ position: { x: 12, y: 18 } });
  await page.waitForTimeout(1200);
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight"); // +40 s: into the song
}
const metrics = async () => {
  const m = await app.evaluate(({ app }) => app.getAppMetrics().map((p) => ({ type: p.type, cpu: p.cpu.percentCPUUsage, mem: p.memory.workingSetSize })));
  const r = m.filter((p) => p.type === "Tab" || p.type === "Renderer");
  const g = m.filter((p) => p.type === "GPU");
  return { rCpu: r.reduce((a, p) => a + p.cpu, 0), rMb: r.reduce((a, p) => a + p.mem, 0) / 1024, gCpu: g.reduce((a, p) => a + p.cpu, 0), gMb: g.reduce((a, p) => a + p.mem, 0) / 1024 };
};
const measure = async (label) => {
  await metrics(); // cpu % is "since the last call"
  await page.waitForTimeout(5000);
  const m = await metrics();
  const draw = await page.evaluate(() => window.__hearthVizCost?.drawMs ?? 0);
  console.log(`${label}: renderer ${m.rCpu.toFixed(1)}% CPU ${m.rMb.toFixed(0)} MB · GPU ${m.gCpu.toFixed(1)}% ${m.gMb.toFixed(0)} MB · draw ${draw.toFixed(2)} ms/frame`);
};
const shot = async (n) => {
  await page.waitForTimeout(1500);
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
const bgToggle = () => look((l) => l.locator("input[type=checkbox]").click());

const hidden = async () => (await page.locator("[data-np-bar]").evaluate((e) => getComputedStyle(e).opacity)) === "0";
await play("FA1RYTALE", "suziksss"); // warm
await page.keyboard.press("v");
await style("Точки");
await measure("dots");
await style("Туман");
await measure("fog");
await shot("warm-fog");
await page.mouse.move(900, 500);
await page.waitForTimeout(3800);
console.log("bar hidden after 3.8 s idle:", await hidden());
await page.screenshot({ path: path.join(out, "fog-idle.png") });
await page.mouse.move(950, 520);
await page.waitForTimeout(700);
console.log("bar back after a move:", !(await hidden()));
await page.locator("button", { hasText: "Вид" }).first().click();
await page.waitForTimeout(3800);
console.log("bar hidden while «Вид» is open (must be false):", await hidden());
await shot("fog-view-popover");
await page.mouse.click(900, 600);
await style("Круг");
await page.locator("button", { hasText: "Вид" }).first().click();
await shot("bars-view-popover");
await page.mouse.click(900, 600);
await page.keyboard.press("Escape");
await play("в твоей голове", "хочуспать"); // cold
await page.keyboard.press("v");
await style("Туман");
await shot("cold-fog");
await page.emulateMedia({ reducedMotion: "reduce" });
await measure("fog, reduced motion");
await app.close();
