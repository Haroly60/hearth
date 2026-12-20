// «Поток» scenes check: every view (Шар / Волна / Обложка), stopped and playing, screenshots + FPS + load
// (% of ONE core from /proc, like loadcheck). Audio muted, play events swallowed.
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir> node scripts/flowscenecheck.mjs <outDir> [w h] [views,comma]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const [W, H] = [process.argv[3] ?? "1440", process.argv[4] ?? "900"];
const views = (process.argv[5] ?? "sphere,wave,cover").split(",");
const extra = JSON.parse(process.env.OPTS ?? "{}"); // more options of the «hero» widget
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-scenes-"));
const args = [`--user-data-dir=${profile}`, "--mute-audio", ...(process.env.ARGS ? process.env.ARGS.split(" ") : []), "."];
const app = await electron.launch({ executablePath: (await import("electron")).default, args, env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ticks = (pid) => {
  const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
  return +f[11] + +f[12];
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(40_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && console.log("console:", m.text().slice(0, 300)));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button");
  try {
    const pid = app.process().pid;
    const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
    if (w) {
      if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
      execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), W]);
      execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), H]);
    }
  } catch {
    /* not niri */
  }
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  const load = async (label) => {
    const pids = await app.evaluate(({ app }) => app.getAppMetrics().map((p) => [p.type, p.pid]));
    const pick = (ts) => pids.filter(([t]) => ts.includes(t)).map(([, p]) => p);
    const sum = (ps) => ps.reduce((a, p) => a + ticks(p), 0);
    const r = pick(["Tab", "Renderer"]);
    const g = pick(["GPU"]);
    const [r0, g0] = [sum(r), sum(g)];
    const frames = await page.evaluate(() => new Promise((ok) => {
      const a = window.__hearthStage?.frames ?? 0;
      setTimeout(() => ok((window.__hearthStage?.frames ?? 0) - a), 5000);
    }));
    const info = await page.evaluate(() => JSON.stringify(window.__hearthStage ?? {}));
    console.log(`${label}: renderer ${((sum(r) - r0) / 5).toFixed(1)}% · GPU process ${((sum(g) - g0) / 5).toFixed(1)}% of a core · ${(frames / 5).toFixed(1)} FPS ${info}`);
  };
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  await page.evaluate((on) => on && localStorage.setItem("hearth.theme.v1", JSON.stringify({ coverAccent: true })), !!process.env.COVER_ACCENT);
  if (process.env.NOQUEUE) await page.evaluate(() => localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false })));
  const setView = async (view) => {
    await page.evaluate(([view, extra]) => {
      const k = "hearth.layout.v1";
      const s = JSON.parse(localStorage.getItem(k) ?? '{"zones":{},"known":{}}');
      s.zones.flow = [{ id: "hero", opts: { view, ...extra } }, { id: "history" }, { id: "discoveries" }];
      localStorage.setItem(k, JSON.stringify(s));
    }, [view, extra]);
    await page.reload();
    await page.waitForSelector("nav button");
    await page.waitForTimeout(1500);
    await nav("Поток");
    await page.waitForSelector("canvas");
    await page.waitForTimeout(3500);
  };
  for (const v of views) {
    await setView(v);
    await shot(`${v}-stopped`);
    if (!process.env.NOLOAD) await load(`${v}, stopped`);
    // after a reload the queue is there, paused: the middle starts «Поток» or goes on with it
    const b = await page.locator("[data-scene]").boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height * (v === "wave" ? 0.2 : 0.5));
    await page.waitForSelector("[data-scene][aria-pressed=true]");
    await page.mouse.move(5, 5);
    await page.waitForTimeout(6000);
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight"); // past the quiet intro
    await page.waitForTimeout(5000);
    await shot(`${v}-playing`);
    if (!process.env.NOLOAD) await load(`${v}, playing`);
    if (process.env.LOOK) {
      await page.locator("button:has-text('Вид')").last().click();
      await page.locator("[data-flow-look] summary").click();
      await page.waitForTimeout(400);
      await shot(`${v}-look`);
    }
    if (process.env.NEXT) {
      await page.keyboard.press("Control+ArrowRight");
      for (const ms of [500, 900, 1800]) {
        await page.waitForTimeout(ms);
        await shot(`${v}-next-${ms}`);
      }
    }
    await page.keyboard.press("Space");
    await page.waitForTimeout(800);
  }
} finally {
  await app.close();
}
