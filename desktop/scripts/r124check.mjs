// Round 124 (owner 2026-12-22): quieter notes — no note from wave to wave, the version question leaves by itself, the
// share of new tracks in the word's place; one row per recording in SoundCloud search; no grey Genius faces.
// HEARTH_DATA=<COPY of the data dir> node scripts/r124check.mjs <out>     (~1 min; the complaint is a stub)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "r124-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r124-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const go = (r) => page.evaluate((x) => window.__hearthNav.go(x), r);
  let complaint = null; // searching → found
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/complaints", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(complaint ? [complaint] : []) }));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.evaluate(() => (document.hasFocus = () => true)); // the window may lie on another workspace

  await go({ page: "library" });
  const row = page.locator(".track-row").first();
  await row.waitFor();
  await row.hover();
  await row.locator('button[title="Играть"]').first().click();
  await page.waitForFunction(() => window.__hearthPlayer().ctx);
  await go({ page: "flow" });
  const wave = (t) => page.locator(`[data-waves] button:text-is("${t}")`).click();
  const ctx = (id) => page.waitForFunction((i) => window.__hearthPlayer().ctx?.source === "wave" && (window.__hearthPlayer().ctx.id ?? "") === i, id, { timeout: 45_000 });
  const toast = page.locator("[data-toast]");
  await wave("Под меня");
  await ctx("");
  await page.waitForTimeout(400);
  ok("own queue replaced: the note with «Вернуть»", /До этого играло.*Вернуть/s.test(await toast.innerText().catch(() => "")), await toast.innerText().catch(() => "—"));
  await shot("1-note");
  await toast.waitFor({ state: "detached" });
  await wave("Спокойное");
  await ctx("mood:calm");
  await page.waitForTimeout(600);
  ok("wave to wave: no note", (await toast.count()) === 0);

  await go({ page: "home" });
  const share = page.locator("[data-flow-card] [data-novelty-share]");
  if (await share.count()) {
    const s = page.locator("[data-flow-card] input[type=range]");
    const b = await s.boundingBox();
    await page.mouse.move(b.x + b.width * 0.3, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.6, b.y + b.height / 2, { steps: 4 });
    ok("the share in the word's place", /\d+%/.test(await share.innerText()), await share.innerText());
    ok("the slider keeps its length", Math.abs((await s.boundingBox()).width - b.width) < 0.5);
    await page.locator("[data-flow-card]").screenshot({ path: path.join(out, "2-slider.png") });
    await page.mouse.up();
    await page.mouse.move(5, 300);
    await page.waitForTimeout(1200);
    ok("then the word again", (await share.innerText()).trim() === "Новое", await share.innerText());
  } else ok("the slider is in the card", false);

  // the version question
  const track = await page.evaluate(async () => (await fetch(`${window.hearth.coreUrl}/library/tracks`).then((r) => r.json()))[3]);
  const base = { id: "c1", kind: "censor", detail: null, title: track.title, artists: track.artists, at_ms: null, message: null, item_id: null, versions: [], track };
  complaint = { ...base, status: "searching", stage: "сравниваю версии", found: null };
  await page.reload();
  await page.waitForSelector("nav button");
  await page.evaluate(() => (document.hasFocus = () => true));
  await page.locator("[data-complaint-search]").waitFor();
  await shot("3-searching");
  complaint = { ...base, status: "found", stage: null, found: { key: "k", title: track.title, by: "someone", source: "youtube", duration_ms: track.duration_ms, why: [] } };
  const ask = page.locator("[data-complaint-ask]");
  await ask.waitFor();
  const t0 = Date.now();
  await page.waitForTimeout(300);
  await shot("4-question");
  await ask.waitFor({ state: "detached", timeout: 30_000 });
  const s = (Date.now() - t0) / 1000;
  ok("the question leaves by itself", s > 15 && s < 25, `${s.toFixed(0)} s`);
  await go({ page: "review" });
  await page.locator("[data-complaint-row]").first().waitFor().catch(() => {});
  ok("it waits in «Проверить»", (await page.locator("[data-complaint-row]").count()) === 1);

  await go({ page: "search" });
  await page.locator("#search-input").fill("Big Baby Tape 4x4");
  const more = page.getByText("Показать треки с SoundCloud");
  const head = page.getByText("Треки с SoundCloud", { exact: false });
  await more.click().catch(() => {});
  await page.getByText("добавится именно эта запись").waitFor();
  await head.first().scrollIntoViewIfNeeded();
  const sc = await page.evaluate(() => fetch(`${window.hearth.coreUrl}/sc/tracks?q=${encodeURIComponent("Big Baby Tape 4x4")}`).then((r) => r.json()));
  ok("«4x4» once", sc.filter((t) => t.title.toLowerCase() === "4x4").length === 1, sc.map((t) => t.title).join(" | "));
  await shot("5-soundcloud");

  await go({ page: "artist", name: "yiko" });
  await page.waitForTimeout(4000);
  await shot("6-artist");
  ok("no grey faces on the disk", !fs.existsSync(path.join(process.env.HEARTH_DATA, "artists", "yiko.genius.webp")));
} finally {
  await app.close();
}
