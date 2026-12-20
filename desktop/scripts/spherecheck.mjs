// «Поток» sphere check: screenshots (stopped / playing, slider 0 · 0.3 · 0.8, mid-fade) and the cost:
// renderer/GPU CPU % and working set on Home, on the «Поток» tab (stopped, playing) and after leaving it.
// Usage: npm run build && node scripts/spherecheck.mjs <outDir> [width height]   (real library; audio muted; playing writes play events)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "spherecheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-sphere-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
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
await page.evaluate((queueOpen) => {
  localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen }));
  localStorage.setItem("hearth.flow", JSON.stringify({ novelty: 0.3, onlyLiked: false, autoWave: true }));
}, !!process.env.QUEUE); // QUEUE=1: with the queue panel open
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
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
  const heap = await page.evaluate(() => (performance.memory?.usedJSHeapSize ?? 0) / 1048576);
  console.log(`${label}: renderer ${m.rCpu.toFixed(1)}% CPU ${m.rMb.toFixed(0)} MB (JS heap ${heap.toFixed(0)}) · GPU ${m.gCpu.toFixed(1)}% ${m.gMb.toFixed(0)} MB`);
};
const shot = async (n, wait = 1500) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n);
};
const sphere = page.locator('[role="button"][aria-pressed]').filter({ has: page.locator("canvas") });
// the «Знакомое ↔ Новое» slider (div-drawn): click at a share of its width
const sliderEl = page.locator("text=Знакомое").locator("xpath=following-sibling::*[1]");
const slider = {
  fill: async (v) => {
    const b = await sliderEl.boundingBox();
    await page.mouse.click(b.x + b.width * Number(v), b.y + b.height / 2);
  },
};
const pressed = async () => (await sphere.getAttribute("aria-pressed")) === "true";

// main sidebar: a click on its empty space folds it to icons and back
const navW = () => page.locator("nav").first().evaluate((n) => n.getBoundingClientRect().width);
{
  const nb = await page.locator("nav").first().boundingBox();
  const w0 = await navW();
  await page.mouse.click(nb.x + nb.width / 2, nb.y + nb.height - 140);
  await page.waitForTimeout(300);
  const w1 = await navW();
  const nb1 = await page.locator("nav").first().boundingBox();
  await page.mouse.click(nb1.x + nb1.width / 2, nb1.y + nb1.height / 2);
  await page.waitForTimeout(300);
  console.log(`sidebar width: ${w0} → click → ${w1} → click → ${await navW()}`);
}
await measure("home");
await nav("Поток");
await page.waitForSelector("canvas");
await shot("stopped-30", 2500);
console.log("sphere cover swaps after opening (must be 0):", JSON.stringify(await page.evaluate(() => window.__hearthSphere)));
// the side panel: a click on its empty space folds / unfolds «Подробности»
const panel = page.locator(".backdrop-blur", { has: page.locator("summary") }).first();
if (await panel.count()) {
  const pb = await panel.boundingBox();
  const isOpen = () => page.locator("details").first().evaluate((d) => d.open);
  await page.mouse.click(pb.x + pb.width - 6, pb.y + pb.height - 6);
  await page.waitForTimeout(300);
  console.log("panel click → details open:", await isOpen());
  await shot("panel-open", 300);
  await page.mouse.click(pb.x + pb.width - 6, pb.y + 6);
  await page.waitForTimeout(300);
  console.log("second click → details open:", await isOpen());
}
await measure("flow tab, stopped");
await slider.fill("0.8");
await shot("fade-mid", 280);
await shot("stopped-80", 1200);
await slider.fill("0");
await shot("stopped-0", 1500);
await slider.fill("0.3");
await page.waitForTimeout(1000);

const box = await sphere.boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
for (let i = 0; i < 40 && !(await pressed()); i++) await page.waitForTimeout(250);
console.log("after 1st click, playing:", await pressed());
await shot("playing", 2000);
await measure("flow tab, playing");
await page.waitForTimeout(20_000); // stats refetch after the play → new «recent» covers → swaps at the back only
console.log("sphere cover swaps:", JSON.stringify(await page.evaluate(() => window.__hearthSphere)));
await page.mouse.click(box.x + box.width / 2 + 60, box.y + box.height / 2 - 60); // off-centre, still on the sphere
await page.waitForTimeout(500);
console.log("after 2nd click, playing:", await pressed());
await page.mouse.click(box.x + 5, box.y + 5); // corner: outside the sphere → nothing
await page.waitForTimeout(500);
console.log("click outside the sphere, playing:", await pressed());

await nav("Главная");
await page.waitForTimeout(1500);
await measure("back on home (sphere unmounted)");
await nav("Поток");
await page.waitForTimeout(1500);
await page.emulateMedia({ reducedMotion: "reduce" });
await page.waitForTimeout(1000);
await measure("flow tab, reduced motion");
await app.close();
