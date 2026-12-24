// Round 141: the sound is a program of Core's. The picture moves, the words have a time, the program killed comes back; what the whole player weighs.
// HEARTH_SILENT=1 HEARTH_AUDIO=<audio/hearth-audio, or empty: the window's sound> HEARTH_DATA=<COPY> node scripts/soundcheck.mjs <out dir>     (Linux, ~45 s)
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const mine = !!process.env.HEARTH_AUDIO;
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-snd-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_QUEUE: "core", HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const kids = (p) => [p, ...execSync(`pgrep -P ${p} || true`).toString().split("\n").filter(Boolean).flatMap((k) => kids(+k))];
const ps = () => kids(app.process().pid).flatMap((p) => {
  try {
    const c = fs.readFileSync(`/proc/${p}/cmdline`, "utf8");
    const name = /type=renderer/.test(c) ? "window" : /AudioService/.test(c) ? "chromium sound" : /gpu/.test(c) ? "gpu" : /hearth-audio/.test(c) ? "hearth-audio" : /ffmpeg/.test(c) ? "ffmpeg" : /serve/.test(c) ? "Core" : /type=/.test(c) ? "other" : /electron/.test(c) ? "main" : null;
    const st = fs.readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].split(" ");
    return name ? [{ p, name, mb: +fs.readFileSync(`/proc/${p}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m)[1] / 1024, cpu: +st[11] + +st[12] }] : [];
  } catch { return []; }
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  ok("the sound is", (await page.evaluate(() => !!globalThis.__hearthMirror.sound)) === mine, mine ? "Core's" : "the window's");
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  await page.locator(".track-row").nth(2).hover();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await page.waitForFunction(() => window.__hearthPlayer().positionMs > 3000, null, { timeout: 20_000 });
  const a = ps();
  await page.waitForTimeout(10_000);
  const b = ps();
  const by = {};
  for (const x of b) by[x.name] = Math.round((by[x.name] ?? 0) + x.mb);
  console.log("plays, the library is open:", Object.entries(by).map((x) => x.join(" ")).join(", "), "=", Object.values(by).reduce((p, q) => p + q, 0), "MB; cpu", b.reduce((s, x) => s + x.cpu - (a.find((y) => y.p === x.p)?.cpu ?? 0), 0) / 10, "% of a core");
  // near the end the next one is ready too
  await page.evaluate(() => window.__hearthSeek(window.__hearthPlayer().durationMs - 15_000));
  await page.waitForTimeout(6000);
  console.log("before the join:", Math.round(ps().reduce((s, x) => s + x.mb, 0)), "MB");
  await page.waitForTimeout(12_000);
  ok("over the join it plays on", (await page.evaluate(() => window.__hearthPlayer())).positionMs > 500);
  await page.keyboard.press("v");
  await page.waitForTimeout(2500);
  const bands = () => page.evaluate(() => { const e = window.__hearthEngine, v = new Float32Array(2048); e.viz.getFloatFrequencyData(v); return [Math.max(...v), v.filter((x) => x > -90).length]; });
  const [x, y] = [await bands(), (await page.waitForTimeout(400), await bands())];
  ok("the picture hears the music", x[0] > -80 && x[1] > 100 && x[0] !== y[0], [x, y]);
  await page.screenshot({ path: path.join(out, `viz-${mine ? "core" : "window"}.png`) });
  if (mine) {
    process.kill(ps().find((q) => q.name === "hearth-audio").p, "SIGKILL");
    await page.waitForTimeout(3500);
    const s = await page.evaluate(() => window.__hearthPlayer());
    await page.keyboard.press("Escape");
    if (!s.playing) await page.keyboard.press("Space");
    await page.waitForFunction((ms) => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs !== ms, s.positionMs, { timeout: 10_000 });
    await page.waitForTimeout(1500);
    ok("the sound program killed: another one plays", (await page.evaluate(() => window.__hearthPlayer())).playing && ps().some((q) => q.name === "hearth-audio"));
  }
} finally {
  const all = kids(app.process().pid);
  await app.close();
  await new Promise((ok) => setTimeout(ok, 1500));
  ok("nothing is left behind", !all.some((p) => { try { return /ffmpeg|hearth/.test(fs.readFileSync(`/proc/${p}/cmdline`, "utf8")); } catch { return false; } }));
}
