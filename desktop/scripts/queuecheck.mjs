// Round 140: the queue lives in Core, the window shows it and makes the sound. Every button of the queue, then a reload.
// HEARTH_DATA=<COPY of the data dir> [HEARTH_QUEUE=window] node scripts/queuecheck.mjs <out dir>     (after npm run build; ~45 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const where = process.env.HEARTH_QUEUE ?? "core";
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, typeof more === "string" ? more : JSON.stringify(more));
  if (!good) process.exitCode = 1;
};
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r140-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_QUEUE: where, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
app.process().stderr.on("data", (d) => /player|Traceback|Error|WARN/.test(String(d)) && console.log("  core:", String(d).trim().slice(0, 600)));
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  page.on("console", (m) => /queue|playback error/.test(m.text()) && console.log("  page:", m.text().slice(0, 300)));
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  const p = () => page.evaluate(() => window.__hearthPlayer());
  const till = (f, a = null, t = 15_000) => page.waitForFunction(f, a, { timeout: t });
  const step = async (name, f) => {
    try {
      await f();
    } catch (e) {
      ok(name, false, String(e.message).split("\n")[0]);
    }
  };
  ok("the queue lives in", (await page.evaluate(() => !!globalThis.__hearthMirror)) === (where === "core"), where);
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  await page.locator(".track-row").nth(2).hover();
  const t0 = Date.now();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await till(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 400);
  let a = await p();
  ok("▶ on a track of the library: the whole library in the queue", a.queue > 900, `${a.queue} tracks, sounds after ${Date.now() - t0} ms`);
  await page.waitForTimeout(2500);
  ok("the clock goes", (await p()).positionMs > a.positionMs + 1500);
  await step("⏭", async () => {
    await page.locator('button[title^="Следующий"]').first().click();
    await till((t) => window.__hearthPlayer().title !== t && window.__hearthPlayer().positionMs > 300, a.title);
    const b = await p();
    ok("⏭", b.index === a.index + 1, `${a.index} → ${b.index}`);
  });
  await step("Space", async () => {
    await page.keyboard.press("Space");
    await till(() => !window.__hearthPlayer().playing);
    const x = (await p()).positionMs;
    await page.waitForTimeout(1200);
    const y = (await p()).positionMs;
    ok("Space: paused, the clock stands", Math.abs(y - x) < 400, [x, y]);
    await page.keyboard.press("Space");
    await till((y) => window.__hearthPlayer().positionMs > y + 500, y);
    ok("Space: goes on from there", (await p()).positionMs < y + 4000);
  });
  await step("seek", async () => {
    await page.evaluate(() => window.__hearthSeek(60_000));
    await page.waitForTimeout(1500);
    const x = (await p()).positionMs;
    ok("seek to 1:00", x > 60_000 && x < 63_000, String(x));
  });
  await step("shuffle", async () => {
    const x = await p();
    await page.locator('button[title*="Перемеш"], button[title*="еремеш"]').first().click();
    await till((q) => window.__hearthPlayer().index === 0, null);
    const y = await p();
    ok("shuffle: the same track, a new order", y.title === x.title && y.index === 0 && y.queue > 900, [y.title, y.queue]);
    await page.locator('button[title*="Перемеш"], button[title*="еремеш"]').first().click();
    await till((i) => window.__hearthPlayer().index === i, x.index);
    ok("shuffle off: the old place", (await p()).title === x.title);
  });
  await step("the end", async () => {
    const x = await p();
    await page.evaluate((ms) => window.__hearthSeek(ms), x.durationMs - 4000);
    await till((t) => window.__hearthPlayer().title !== t, x.title, 12_000);
    await page.waitForTimeout(1500);
    const y = await p();
    ok("the end of a track: the next one by itself", y.index === x.index + 1 && y.playing && y.positionMs > 500, [x.index, y.index, y.positionMs]);
  });
  await step("a wave", async () => {
    await page.evaluate(() => window.__hearthFlow({ kind: "artist", name: "dekma" }));
    await till(() => window.__hearthPlayer().ctx?.source === "wave" && window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 300, null, 30_000);
    const x = await p();
    ok("a wave by dekma", x.artists.includes("dekma"), [x.title, x.queue]);
    ok("its note with «Вернуть»", await page.locator("[data-toast] button:has-text('Вернуть')").isVisible());
    for (let i = 0; i < x.queue; i++) {
      await page.keyboard.press("Control+ArrowRight");
      await page.waitForTimeout(700);
    }
    await page.waitForTimeout(3500);
    const y = await p();
    ok("skipped through: it brings more", y.ctx?.source === "wave" && y.queue > x.queue, [x.queue, y.queue]);
    await page.locator("[data-toast] button:has-text('Вернуть')").click().catch(() => {});
  });
  await step("volume", async () => {
    await page.evaluate(() => window.__hearthNav.go({ page: "flow" }));
    const s = page.locator("main input[aria-label='Доля нового']");
    await s.focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
    const v = Number(await s.inputValue());
    await page.waitForTimeout(1500);
    ok("a slider by the keys: no jumping back", Number(await s.inputValue()) === v, String(v));
  });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, `queue-${where}.png`) });
  await step("reload", async () => {
    const x = await p();
    await page.reload();
    await page.waitForSelector("nav button");
    await till((q) => window.__hearthPlayer().queue === q, x.queue);
    await page.waitForTimeout(500);
    const y = await p();
    if (await page.evaluate(() => !!globalThis.__hearthMirror?.sound)) {
      // the sound is Core's: it has not stopped
      return ok("the window opened anew: the music plays on", y.title === x.title && y.playing && y.positionMs > x.positionMs, [x.positionMs, y.positionMs]);
    }
    ok("the window opened anew: the same queue, paused, the same place", y.title === x.title && !y.playing && Math.abs(y.positionMs - x.positionMs) < 4000, [x.positionMs, y.positionMs]);
    await page.keyboard.press("Space");
    await till((ms) => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > ms + 300, y.positionMs);
    ok("▶ goes on from there", true);
  });
} finally {
  const last = await app.firstWindow().then((w) => w.evaluate(() => window.__hearthPlayer())).catch(() => null);
  const mem = where === "core" ? app.process().pid : 0;
  if (mem) console.log("memory of Core:", fs.readFileSync(`/proc/${fs.readFileSync(`/proc/${mem}/task/${mem}/children`, "utf8").trim().split(" ").find((q) => fs.readFileSync(`/proc/${q}/cmdline`, "utf8").includes("serve"))}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m)[1] >> 10, "MB");
  await app.close();
  if (where === "core") {
    const kept = JSON.parse(fs.readFileSync(path.join(process.env.HEARTH_DATA, "player.json"), "utf8"));
    const q = JSON.parse(kept["hearth.player.v1"]);
    ok("quit: the queue is saved at the second it stood", q.queue.length === last.queue && Math.abs(q.positionMs - last.positionMs) < 1500, [q.positionMs, last.positionMs]);
  }
}
