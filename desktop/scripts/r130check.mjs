// Round 130 (owner 2026-12-23): the wave by an artist in the real window, with real downloads: how its queue is built up.
// HEARTH_DATA=<COPY of the data dir> node scripts/r130check.mjs "<artist>" [skip]     (~100 s, network)
// "-" for the artist: the plain wave, everything is heard to the end (with skip)
// skip: their own songs are skipped after 2 s, the others play 4 s and are taken to the end
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const artist = process.argv[2] ?? "Clonnex";
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r130-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.on("pageerror", (e) => console.log("FAIL page error", e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const t0 = Date.now();
  page.on("response", async (r) => {
    if (!r.url().endsWith("/flow/next")) return;
    const q = JSON.parse(r.request().postData());
    const j = (await r.json().catch(() => null))?.tracks;
    console.log(`${Math.round((Date.now() - t0) / 1000)} s`, q.must ? "must" : "    ", Array.isArray(j) ? j.map((t) => t.artists.join("+") + (t.preview ? "*" : "")).join(" | ") || "—" : r.status());
  });
  await page.evaluate((name) => window.__hearthFlow(name === "-" ? null : { kind: "artist", name }), artist);
  if (process.argv[3] !== "skip") await page.waitForTimeout(90_000);
  else {
    await page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 0, null, { timeout: 30_000 });
    let was = null;
    while (Date.now() - t0 < (artist === "-" ? 60_000 : 85_000)) {
      const now = await page.evaluate(() => window.__hearthPlayer());
      const key = `${now.index} ${now.title}`;
      if (key === was || now.positionMs < 1500 || !now.playing) {
        await page.waitForTimeout(250);
        continue;
      }
      was = key;
      const theirs = now.artists?.[0] === artist;
      console.log(`${Math.round((Date.now() - t0) / 1000)} s`, theirs ? "SKIP" : "play", now.artists?.join("+"), "—", now.title);
      if (theirs) await page.locator('button[title^="Следующий трек"]').click();
      else {
        await page.waitForTimeout(1500);
        // «played to the end» needs most of it heard: the probe says so to the wave itself
        await page.evaluate(() => window.__hearthEnd());
      }
    }
  }
  console.log(JSON.stringify(await page.evaluate(() => window.__hearthPlayer())));
} finally {
  await app.close();
}
