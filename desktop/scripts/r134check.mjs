// Round 134: the cover background drifts without a CSS animation, the state is not written on pause, a track goes over to the next.
// HEARTH_DATA=<COPY of the data dir> node scripts/r134check.mjs <out dir>     (after npm run build; ~40 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r134-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  await page.evaluate(() => localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, npMode: "lyrics", vizStyle: "circle", vizScale: 0.5, coverBg: true })));
  await page.reload();
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  const st = () => page.evaluate(() => window.__hearthPlayer());
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  await page.locator(".track-row").nth(2).hover();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 500, null, { timeout: 20_000 });
  await page.keyboard.press("v");
  await page.waitForSelector("[style*='blob:']", { timeout: 15_000 });
  const where = () => page.evaluate(() => document.querySelector("[style*='blob:']").style.transform);
  const a = await where();
  await page.waitForTimeout(2500);
  const b = await where();
  ok("the background moves", a !== b, `${a} → ${b}`);
  await page.waitForTimeout(6000);
  await page.screenshot({ path: path.join(out, "lyrics.png") });
  // pause: the position stands; play: it goes on at once
  await page.keyboard.press("Space");
  await page.waitForTimeout(700);
  const p1 = await st();
  await page.waitForTimeout(1500);
  const p2 = await st();
  ok("paused: it stands", !p2.playing && p1.positionMs === p2.positionMs, `${p1.positionMs | 0} ${p2.positionMs | 0}`);
  await page.keyboard.press("Space");
  await page.waitForTimeout(1200);
  const p3 = await st();
  ok("plays on, the time moves", p3.playing && p3.positionMs > p2.positionMs + 400, `${p3.positionMs | 0}`);
  // minimised: the next track takes over by itself
  await page.evaluate((ms) => window.__hearthSeek(ms), p3.durationMs - 7000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  await page.waitForTimeout(12_000);
  const p4 = await st();
  ok("minimised: the next track plays", p4.playing && p4.index === p3.index + 1 && p4.positionMs > 1500, `${p3.index} → ${p4.index}, ${p4.positionMs | 0}`);
} finally {
  await app.close();
}
