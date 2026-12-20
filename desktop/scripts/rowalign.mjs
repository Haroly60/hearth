// Строка трека: ники исполнителей и альбом на одной линии с названием, хотя зоны нажатия шире (owner 2026-12-11).
// HEARTH_DATA=<COPY of the data dir> node scripts/rowalign.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "rowalign-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-row-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  // a wide window (its size is niri's): artist and album get their own columns
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(0.5));
  await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
  await page.waitForSelector(".track-row");
  await page.waitForTimeout(800);
  // the text baseline of each cell: a Range around its text (padding of the hit areas does not count)
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll(".track-row")].slice(0, 8).map((r) => {
      const mid = (el) => {
        if (!el) return null;
        const rg = document.createRange();
        rg.selectNodeContents(el);
        const b = rg.getBoundingClientRect();
        return b.height ? Math.round((b.top + b.bottom) / 2) : null;
      };
      const cells = r.children;
      return { title: mid(cells[1].querySelector("span")), artist: mid(cells[2]?.querySelector("button")), album: mid(cells[3]), time: mid(cells[cells.length - 1]) };
    }),
  );
  // the hit area of a nick is the row's height (a click above the text is not a miss)
  const hit = await page.evaluate(() => {
    const b = document.querySelector(".track-row [data-hit]:not([data-like])")?.getBoundingClientRect();
    const r = document.querySelector(".track-row")?.getBoundingClientRect();
    return b && r ? { nick: Math.round(b.height), row: Math.round(r.height) } : null;
  });
  ok("nick's hit area = row height", !!hit && hit.nick >= hit.row - 1, JSON.stringify(hit));
  for (const [i, r] of rows.entries()) {
    const off = [r.artist, r.album, r.time].filter((v) => v != null).map((v) => Math.abs(v - r.title));
    ok(`row ${i + 1}: artist / album / time on the title's line`, off.every((d) => d <= 1), JSON.stringify(r));
  }
  await page.locator(".track-row").nth(1).hover();
  await page.screenshot({ path: path.join(out, "1-tracks.png"), clip: { x: 300, y: 100, width: 660, height: 200 } });
} finally {
  await app.close();
}
