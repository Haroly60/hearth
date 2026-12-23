// Round 130 (owner 2026-12-23): the wave by an artist in the real window, with real downloads: how its queue is built up.
// HEARTH_DATA=<COPY of the data dir> node scripts/r130check.mjs "<artist>"     (~100 s, network)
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
    const j = await r.json().catch(() => null);
    console.log(`${Math.round((Date.now() - t0) / 1000)} s`, q.must ? "must" : "    ", Array.isArray(j) ? j.map((t) => t.artists.join("+") + (t.preview ? "*" : "")).join(" | ") || "—" : r.status());
  });
  await page.evaluate((name) => window.__hearthFlow({ kind: "artist", name }), artist);
  await page.waitForTimeout(90_000);
  console.log(JSON.stringify(await page.evaluate(() => window.__hearthPlayer())));
} finally {
  await app.close();
}
