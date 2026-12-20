// Round 30: a click on a track of N95 «LO-FUCKWORK 3» (not in the library): what the bar says, when it plays. Downloads: ONLY on a copy.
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
await page.locator("main").getByText("LO-FUCKWORK 3", { exact: true }).first().click();
await page.locator("main").getByText("GO'HEAD", { exact: true }).first().waitFor({ timeout: 30_000 });
const t0 = Date.now();
await page.locator("main div.group.grid", { hasText: "sad" }).first().locator('button[title="Слушать полностью с этого трека"]').click();
const seen = new Set();
let playedAt = null;
while (Date.now() - t0 < 60_000) {
  const bar = await page.locator("footer, div.border-t").last().innerText().catch(() => "");
  const line = bar.split("\n").find((l) => /…|ЗАГРУЖ|ИЩУ|БЕРУ|СКАЧИВ|ПРОВЕР/i.test(l));
  if (line && !seen.has(line)) {
    seen.add(line);
    console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s  ${line}`);
    if (seen.size === 1) await shot("stage", 0);
  }
  // the bar's elapsed time moved off 0:00 = the track plays
  const playing = await page.evaluate(() => [...document.querySelectorAll("span, div")].some((e) => e.childElementCount === 0 && /^0:0[1-9]$/.test(e.textContent ?? "")));
  if (playing) {
    playedAt = (Date.now() - t0) / 1000;
    break;
  }
  await page.waitForTimeout(250);
}
console.log("playing after", playedAt, "s");
await shot("playing", 500);
await app.close();
