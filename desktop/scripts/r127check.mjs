// Round 127 (owner 2026-12-23): the lyrics' line stays put when the queue opens; «Базовый» without format/bitrate, the
// «Поток» card on the blurred cover; the card about a track that cannot be played stays and offers what to do.
// HEARTH_DATA=<COPY of the data dir> node scripts/r127check.mjs <out>     (~40 s; the failed track is a stub)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "r127-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r127-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.evaluate(() => (document.hasFocus = () => true));
  // one long line that wraps differently in a narrower column, sung for the whole check
  const words = "Очень длинная строка песни, которая в узкой колонке обязательно переносится на ещё одну строчку";
  const text = Array.from({ length: 30 }, (_, i) => `[00:${String(i < 8 ? 0 : 50).padStart(2, "0")}.${String(i).padStart(2, "0")}]${i + 1} ${words}`).join("\n");
  await page.route(/\/lyrics/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ text, synced: true, offset_ms: 0, retry: false }) }));

  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  const row = page.locator(".track-row").first();
  await row.waitFor();
  await row.hover();
  await row.locator('button[title="Играть"]').first().click();
  await page.waitForFunction(() => window.__hearthPlayer().ctx);
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  await page.waitForTimeout(1200);
  ok("the card lies on the blurred cover", (await page.locator("[data-flow-card] .blur-2xl").count()) === 1);
  ok("no format / bitrate in the player", !/кбит|kbps|FLAC \d/i.test(await page.locator('button[title="Предыдущий трек (Ctrl+←)"]').locator("xpath=../../../..").innerText()));
  await shot("1-home");

  await page.locator('button[title="Текст песни"]').click();
  await page.waitForSelector("[data-line]");
  await page.waitForTimeout(1500);
  const measure = async (label, oneColumn) => {
    const xs = await page.evaluate(async () => {
      const at = () => {
        const el = [...document.querySelectorAll("[data-line]")].find((e) => e.className.includes("scale-[1.04]"));
        const r = document.createRange();
        r.selectNodeContents(el);
        const b = r.getClientRects()[0];
        return [b.left, b.top, el.offsetHeight, el.dataset.line];
      };
      const all = [at()];
      document.querySelector('button[title*="чередь (Q)"], button[title="Скрыть очередь (Q)"]').click();
      const end = performance.now() + 900;
      while (performance.now() < end) {
        // after the frame is painted: inside rAF the observers have not run yet, and the place read is never shown
        await new Promise((f) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = f; c.port2.postMessage(0); }));
        all.push(at());
      }
      return all;
    });
    const d = (k) => Math.max(...xs.map((x) => Math.abs(x[k] - xs[0][k])));
    ok(`${label}: the line stays`, (oneColumn || d(0) < 2) && d(1) < (oneColumn ? 10 : 2), // one column: a smaller font, the same row
      `max shift x ${d(0).toFixed(1)} y ${d(1).toFixed(1)} px, line height ${xs[0][2]} → ${xs.at(-1)[2]}, frames ${xs.length}`);
  };
  const size = await page.evaluate(() => [innerWidth, innerHeight]);
  console.log("window", size.join("×"));
  await shot("2-text");
  // narrow: with the queue the cover gives its place to the text (one column), so the text starts further left
  await measure("narrow, queue on", true);
  await shot("3-text-queue");
  await measure("narrow, queue off", true);
  const zoom = (z) => app.evaluate(({ BrowserWindow }, k) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(k), z);
  await zoom(0.6); // as wide as a full-screen window
  await page.waitForTimeout(700);
  console.log("window", await page.evaluate(() => `${innerWidth}×${innerHeight}`));
  await measure("wide, queue on");
  await shot("3-wide-queue");
  await measure("wide, queue off");
  await zoom(1);

  // a track that is under DRM on SoundCloud while YouTube is silent
  await page.route("**/listen/prepare", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(JSON.parse(r.request().postData()).deezer_ids.map((id) => ({
      deezer_id: id, track_id: null, track: null, status: "not_found", reason: "YouTube временно не отдаёт музыку этому адресу — попробуй позже",
      why: { drm_url: "https://soundcloud.com/0x3-music/khaki", later_s: 600, silent: ["YouTube"], asked: ["YouTube", "SoundCloud"], broke: false } }))) }));
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__hearthNav.go({ page: "search", q: "0x3 khaki" }));
  await page.evaluate(() => window.__hearthListen?.({ single: true, albumId: null, deezer_id: 4289781382, title: "Khaki", artist: "0x3", artists: ["0x3"], cover: null, cover_small: null, release_date: null, record_type: "single", nb_tracks: 1, explicit: false, genres: [], in_library_count: 0,
    tracks: [{ deezer_id: 4289781382, position: 1, title: "Khaki", artists: ["0x3"], duration_ms: 133000, explicit: false, preview: "https://x/y.mp3", track_id: null, in_library: false, track: null }] }));
  const card = page.locator("[data-listen-failed]");
  await card.waitFor();
  await page.waitForTimeout(9000);
  ok("the card stays", (await card.count()) === 1);
  console.log("    ", (await card.innerText()).replace(/\n+/g, " | "));
  await shot("4-failed");
} finally {
  await app.close();
}
