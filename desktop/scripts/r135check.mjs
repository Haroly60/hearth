// Round 135: what is not seen is not drawn (the sphere, the dots), and it all is back when it is seen again.
// HEARTH_DATA=<COPY of the data dir> node scripts/r135check.mjs <out dir>     (after npm run build; ~35 s)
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
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r135-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  // every canvas on the page: how often it is cleared (a frame of the dots) in a second
  await page.evaluate(() => {
    const f = CanvasRenderingContext2D.prototype.clearRect;
    window.__clears = 0;
    CanvasRenderingContext2D.prototype.clearRect = function (...a) {
      if (this.canvas.closest("main")) window.__clears++;
      return f.apply(this, a);
    };
  });
  const go = (p) => page.evaluate((p) => window.__hearthNav.go({ page: p }), p);
  const rate = async (sec = 2) => {
    const a = await page.evaluate(() => [window.__clears, window.__hearthStage.frames]);
    await page.waitForTimeout(sec * 1000);
    const b = await page.evaluate(() => [window.__clears, window.__hearthStage.frames]);
    return { dots: (b[0] - a[0]) / sec, sphere: (b[1] - a[1]) / sec };
  };
  await go("library");
  await page.locator(".track-row").nth(2).hover();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 500, null, { timeout: 20_000 });
  const main = page.locator("main");
  await main.evaluate((m) => (m.scrollTop = 1500));
  await page.waitForTimeout(500);
  const top = await main.evaluate((m) => m.scrollTop);
  await page.keyboard.press("v");
  await page.waitForTimeout(800);
  ok("the page under the player is not painted", (await main.evaluate((m) => getComputedStyle(m).visibility)) === "hidden");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  ok("closed: the list is where it was", (await main.evaluate((m) => (getComputedStyle(m).visibility === "visible" ? m.scrollTop : -1))) === top, `${top}`);

  await go("flow");
  await page.waitForSelector("main canvas");
  await page.waitForTimeout(2500);
  let r = await rate();
  ok("«Поток» in sight: both draw", r.sphere > 20 && r.dots > 8, JSON.stringify(r));
  await page.screenshot({ path: path.join(out, "flow-before.png") });
  await page.keyboard.press("v");
  await page.waitForTimeout(500);
  r = await rate();
  ok("under the player: nothing", r.sphere === 0 && r.dots === 0, JSON.stringify(r));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  r = await rate();
  ok("closed: both draw again", r.sphere > 20 && r.dots > 8, JSON.stringify(r));
  await page.screenshot({ path: path.join(out, "flow-after.png") });
  await main.evaluate((m) => (m.scrollTop = m.scrollHeight));
  await page.waitForTimeout(500);
  r = await rate();
  const gone = await page.evaluate(() => [...document.querySelectorAll("main canvas")].every((c) => c.getBoundingClientRect().bottom <= 0));
  ok(gone ? "scrolled away: nothing" : "(the page is too short to scroll it away)", !gone || (r.sphere === 0 && r.dots === 0), JSON.stringify(r));
  await main.evaluate((m) => (m.scrollTop = 0));
  // Windows / macOS: what electron/main.ts sends when the window is minimised
  const shown = (v) => app.evaluate(({ BrowserWindow }, v) => BrowserWindow.getAllWindows()[0].webContents.send("win:shown", v), v);
  await shown(false);
  await page.waitForTimeout(500);
  r = await rate();
  ok("told «minimised»: nothing", r.sphere === 0 && r.dots === 0, JSON.stringify(r));
  await shown(true);
  await page.waitForTimeout(500);
  r = await rate();
  ok("told «back»: both draw", r.sphere > 20 && r.dots > 8, JSON.stringify(r));
} finally {
  await app.close();
}
