// Round 151 (owner 2026-12-25): the switch that keeps the sound open after a pause reaches the sound program; YouTube has the song and does not give it.
// HEARTH_SILENT=1 HEARTH_AUDIO=<audio/hearth-audio> HEARTH_DATA=<COPY of the data dir> node scripts/r151check.mjs <out dir>     (~15 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r151-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.evaluate(() => window.__hearthNav.go({ page: "settings" }));
  const row = page.locator("[data-keep-sound]");
  await row.waitFor();
  await row.locator("button, input").first().click();
  await page.waitForTimeout(500);
  const cfg = await page.evaluate(() => fetch(window.hearth.coreUrl + "/settings").then((r) => r.json()));
  ok("«Не давать наушникам заснуть»: on", cfg.keep_sound === true);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(out, "keep.png") });
  await page.evaluate(() => {
    const track = { deezer_id: 1, position: 1, title: "art dealer", artists: ["Shiny Ruby"], duration_ms: 1000, explicit: false, preview: "x", in_library: false };
    const why = { drm_url: null, later_s: 600, silent: [], asked: ["hitparad", "SoundCloud", "YouTube"], broke: false, yt: { url: "https://music.youtube.com/watch?v=x", there: true } };
    globalThis.__hearthMirror.stores.get("listen").raw({ album: null, failed: { title: "art dealer", artists: ["Shiny Ruby"], cover: null, page: null, reason: null, why, track, album: { deezer_id: 1, tracks: [track] }, retryAt: Date.now() + 600_000 } });
  });
  const note = page.locator("[data-listen-failed]");
  await note.waitFor();
  await page.waitForTimeout(400);
  ok("the card: YouTube has it, the link is there", (await note.innerText()).includes("На YouTube трек есть") && (await note.locator("a", { hasText: "YouTube" }).count()) === 1, (await note.innerText()).replace(/\n/g, " | "));
  await page.screenshot({ path: path.join(out, "yt.png") });
} finally {
  await app.close();
}
