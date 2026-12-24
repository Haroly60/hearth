// Round 128 (owner 2026-12-23): two early skips in a row in «Поток» — what is queued is picked anew at once; one is not enough.
// HEARTH_DATA=<COPY of the data dir> node scripts/r128check.mjs <track ids.json> [out.png]     (~15 s; the portions are stubs)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const ids = JSON.parse(fs.readFileSync(process.argv[2], "utf8")); // 12 tracks with a file
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r128-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.evaluate(() => (document.hasFocus = () => true));
  const asked = [];
  let all = []; // the tracks as the window itself gets them, those that have a file here
  page.on("response", async (r) => {
    if (r.request().method() !== "GET" || !/\/tracks(\?|$)/.test(r.url())) return;
    const j = await r.json().catch(() => []);
    const got = (j.items ?? j).filter?.((t) => ids.includes(t.id)) ?? [];
    if (got.length > all.length) all = got;
  });
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  await page.locator(".track-row").first().waitFor();
  await page.waitForTimeout(1500);
  console.log("tracks", all.length);
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  await page.route("**/flow/next", async (r) => {
    const body = JSON.parse(r.request().postData());
    asked.push(body.feedback.map((f) => f.event));
    await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ novelty: null, tracks: all.filter((t) => !body.exclude.includes(t.id)).slice(0, asked.length === 1 ? 6 : 5) }) });
  });
  await page.locator("[data-flow-card] button").first().click();
  const queue = () => page.evaluate(() => { const p = window.__hearthPlayer(); return { ctx: p.ctx, index: p.index, title: document.title }; });
  await page.waitForFunction(() => window.__hearthPlayer().ctx, null, { timeout: 15_000 });
  await page.waitForTimeout(2500);
  const next = page.locator('button[title^="Следующий трек"]');
  await next.click();
  await page.waitForTimeout(2200);
  ok("one skip: nothing is asked", asked.length === 1, JSON.stringify(asked));
  await next.click();
  await page.waitForTimeout(1500);
  ok("two in a row: asked anew, with both", asked.length === 2 && asked[1].join() === "skip,skip", JSON.stringify(asked));
  ok("the music goes on", !!(await queue()).ctx, JSON.stringify(await queue()));
  if (process.argv[3]) await page.screenshot({ path: process.argv[3] });
} finally {
  await app.close();
}
