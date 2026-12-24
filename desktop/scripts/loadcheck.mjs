// Load by mode (2026-12-04): CPU (% of one core, averaged over 8 s) and memory (PSS) of every process —
// Electron main / renderer / GPU / audio + the Core sidecar — on each screen the player can be in.
// Usage: npm run build && node scripts/loadcheck.mjs [width height]
// Real library; audio muted; play events are swallowed (stats stay clean). Linux only (/proc).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const HZ = 100; // USER_HZ
const SEC = 8;
const procStat = (pid) => {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
    return { ppid: +f[1], ticks: +f[11] + +f[12] };
  } catch {
    return null;
  }
};
// how often its threads wake up: what a quiet laptop pays for (the CPU cannot sleep deeply), hardly seen in %
const wakes = (pids) => {
  const n = new Map(); // by thread: one that ends must not take its count away
  for (const pid of pids)
    try {
      for (const t of fs.readdirSync(`/proc/${pid}/task`)) n.set(t, +(fs.readFileSync(`/proc/${pid}/task/${t}/status`, "utf8").match(/^voluntary_ctxt_switches:\s+(\d+)/m)?.[1] ?? 0));
    } catch {
      /* gone */
    }
  return n;
};
const pss = (pid) => {
  try {
    const m = fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+) kB/m);
    return m ? +m[1] / 1024 : 0;
  } catch {
    return 0;
  }
};
const cmd = (pid) => {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
  } catch {
    return "";
  }
};
const tree = (root) => {
  const all = fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number);
  const out = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (!out.has(p) && out.has(procStat(p)?.ppid)) (out.add(p), (grew = true));
  }
  return [...out];
};

const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-load-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: process.env.LOOK ?? "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
// on a copy of the data (HEARTH_DATA) nothing is intercepted: Playwright turns the HTTP cache off while it does
if (!process.env.HEARTH_DATA) await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
try {
  const pid = app.process().pid;
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), process.argv[2] ?? "1440"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), process.argv[3] ?? "900"]);
  }
} catch {
  /* not niri */
}
await page.evaluate(() => localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, npMode: "viz", vizStyle: "circle", vizScale: 0.5, coverBg: true })));
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

const mainPid = app.process().pid;
async function groups() {
  const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.serviceName ?? m.name ?? "" })));
  const known = new Map(metrics.map((m) => [m.pid, m.type === "Browser" ? "main" : m.type === "Tab" || m.type === "Renderer" ? "renderer" : m.type === "GPU" ? "gpu" : m.type === "Utility" ? (/audio/i.test(m.name) ? "audio" : "utility") : m.type.toLowerCase()]));
  const g = new Map();
  for (const p of tree(mainPid)) {
    let k = known.get(p);
    if (!k) {
      const c = cmd(p);
      k = /hearth|python|uvicorn/.test(c) && !/electron/.test(c) ? "core" : /zygote/.test(c) ? "zygote" : "other";
    }
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(p);
  }
  return g;
}
const rows = [];
async function measure(label) {
  const g = await groups();
  const t0 = new Map([...g].map(([k, ps]) => [k, ps.reduce((a, p) => a + (procStat(p)?.ticks ?? 0), 0)]));
  const w0 = new Map([...g].map(([k, ps]) => [k, wakes(ps)]));
  await page.waitForTimeout(SEC * 1000);
  const r = { label };
  let cpu = 0;
  let wake = 0;
  let mem = 0;
  for (const [k, ps] of g) {
    const d = (ps.reduce((a, p) => a + (procStat(p)?.ticks ?? 0), 0) - t0.get(k)) / HZ / SEC * 100;
    const m = ps.reduce((a, p) => a + pss(p), 0);
    const w = [...wakes(ps)].reduce((a, [t, n]) => a + n - (w0.get(k).get(t) ?? 0), 0) / SEC;
    r[k] = { cpu: d, mem: m, wake: w };
    wake += w;
    cpu += d;
    mem += m;
  }
  r.total = { cpu, mem, wake };
  rows.push(r);
  const f = (k) => (r[k] ? `${k} ${r[k].cpu.toFixed(1)}%/${r[k].mem.toFixed(0)}/${r[k].wake.toFixed(0)}w` : "");
  console.log(`${label.padEnd(30)} ВСЕГО ${cpu.toFixed(1)}% CPU ${mem.toFixed(0)} МБ ${wake.toFixed(0)} пробужд/с | ${["renderer", "gpu", "main", "audio", "core", "utility", "zygote"].map(f).filter(Boolean).join(" · ")}`);
}

const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
const win = (fn) => app.evaluate(({ BrowserWindow }, fn) => BrowserWindow.getAllWindows()[0][fn](), fn);
const style = async (label) => {
  const view = page.locator("[data-np-bar] button", { hasText: "Вид" }).last();
  await view.click();
  await page.locator('[aria-label="Стиль визуализатора"] button', { hasText: label }).click();
  await view.click();
};

await page.waitForTimeout(5000); // let start-up work settle
if (process.env.ONLY === "flow") {
  // the sphere: playing, then paused and calmed down (its frames and the time of each — window.__hearthStage)
  await nav("Библиотека");
  await page.locator(".track-row").nth(2).hover();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 500, null, { timeout: 20_000 });
  await nav("Поток");
  await page.waitForSelector("canvas");
  await page.waitForTimeout(6000);
  await measure("Поток (шар), играет");
  await page.keyboard.press("Space");
  await page.waitForTimeout(12_000);
  await measure("Поток (шар), пауза, успокоился");
  await app.close();
  process.exit(0);
}
const playOne = async () => {
  await nav("Библиотека");
  await page.locator(".track-row").nth(2).hover();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 500, null, { timeout: 20_000 });
};
if (process.env.ONLY === "under") {
  // the player screen over «Поток»: the sphere and the dots under it must not draw
  await playOne();
  await nav("Поток");
  await page.waitForSelector("canvas");
  await page.waitForTimeout(2500);
  const frames = () => page.evaluate(() => window.__hearthStage.frames);
  await page.keyboard.press("v");
  await page.waitForTimeout(1500);
  const f = await frames();
  await measure("«Круг» поверх «Потока»");
  console.log("  кадров шара под ним за замер:", (await frames()) - f);
  await page.mouse.move(700, 400); // the bar hides itself
  await page.mouse.move(600, 40);
  await page.waitForTimeout(700);
  await page.locator("button", { hasText: "Текст" }).first().click();
  await page.waitForTimeout(1500);
  await measure("«Текст» поверх «Потока»");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(1000);
  const b = await frames();
  await page.waitForTimeout(2000);
  console.log("  закрыл: кадров шара в секунду", ((await frames()) - b) / 2);
  await app.close();
  process.exit(0);
}
if (process.env.ONLY === "look") {
  // one look (LOOK=base|simple): Home in silence, then playing, then what the player screen adds
  await measure("Главная, тишина");
  await playOne();
  await nav("Главная");
  await page.waitForTimeout(6000);
  await measure("Главная, играет");
  await app.close();
  process.exit(0);
}
if (process.env.ONLY === "viz") {
  await nav("Библиотека");
  await page.locator(".track-row").nth(2).hover();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 500, null, { timeout: 20_000 });
  await page.keyboard.press("v");
  await page.waitForTimeout(1500);
  for (const s of ["Круг", "Точки", "Туман"]) {
    await style(s);
    await page.waitForTimeout(1500);
    await measure(`Сейчас играет: ${s}`);
  }
  await app.close();
  process.exit(0);
}
await measure("Главная, тишина");
await win("minimize");
await page.waitForTimeout(1500);
await measure("Свёрнуто, тишина");
await win("restore");

await nav("Поиск");
await page.fill("#search-input", "FA1RYTALE suziksss");
await page.waitForTimeout(500);
await page.locator(".track-row").first().click({ position: { x: 12, y: 18 } });
await page.waitForTimeout(2500);
for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
await nav("Главная");
await page.waitForTimeout(1500);
await measure("Главная, играет");
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
if (process.env.QUICK) {
  await app.close();
  process.exit(0);
}
await nav("Библиотека");
await page.waitForTimeout(2000);
await page.mouse.move(800, 500);
for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 900);
await measure("Библиотека, играет");
await win("minimize");
await page.waitForTimeout(1500);
await measure("Свёрнуто, играет");
await win("restore");
await page.waitForTimeout(800);
await page.keyboard.press("q");
await page.waitForTimeout(800);
await measure("Библиотека + очередь, играет");
if (process.env.QUEUE_ONLY) {
  await app.close();
  process.exit(0);
}
await page.keyboard.press("q");
await page.keyboard.press("v");
await page.waitForTimeout(1500);
for (const s of ["Круг", "Точки", "Туман"]) {
  await style(s);
  await page.waitForTimeout(1500);
  await measure(`Сейчас играет: ${s}`);
}
await page.locator("button", { hasText: "Текст" }).first().click();
await page.waitForTimeout(1500);
const lyrics = await page.evaluate(() => JSON.parse(localStorage.getItem("hearth.ui.v1") ?? "{}").npMode);
await measure(`Сейчас играет: текст (${lyrics})`);
await page.keyboard.press("Escape");
await page.waitForTimeout(800);
await nav("Поток");
await page.waitForSelector("canvas");
await page.waitForTimeout(2500);
await measure("Поток (шар), играет");
await page.keyboard.press("Space");
await page.waitForTimeout(9000); // it calms down first
await measure("Поток (шар), пауза");
await nav("Главная");
await page.waitForTimeout(3000);
await measure("Главная, пауза (после всего)");
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(rows, null, 1));
await app.close();
