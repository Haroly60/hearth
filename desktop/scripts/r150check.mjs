// Round 150 (owner 2026-12-25): ✕ does not flash the old results; the base look; ▶ on a song only Genius knows; a release's cover that was not there yet.
// HEARTH_SILENT=1 HEARTH_DATA=<COPY of the data dir> node scripts/r150check.mjs <out dir>     (~40 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r150-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  const side = await page.locator("nav button").evaluateAll((l) => l.map((b) => b.title || b.innerText));
  ok("base: no search and «Поток» in the sidebar", !side.some((t) => /^(Поиск|Поток)$/.test(t.trim())), side.map((t) => t.trim()).filter(Boolean));
  const box = (l) => page.locator(l).first().boundingBox();
  const [h, s] = [await box("[data-greeting-search] h1"), await box("[data-greeting-search] [data-home-search]")];
  const wide = (await page.evaluate(() => document.querySelector("main").clientWidth)) > 700; // else one under the other
  ok(`base: the search ${wide ? "to the right of" : "under"} the greeting`, wide ? s.x > h.x + 100 && Math.abs(s.y + s.height / 2 - h.y - h.height / 2) < 12 : s.y > h.y, [h, s].map((b) => Object.values(b).map(Math.round)));
  // ✕: every frame is looked at
  await page.fill("#search-input", "lxner");
  await page.locator("[data-results]").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    window.__seen = 0;
    new MutationObserver(() => document.querySelector("[data-results]") && window.__seen++).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator("[data-home-search] button[title='Очистить']").click();
  await page.waitForTimeout(500);
  ok("✕ on a folded query: the results do not flash", (await page.evaluate(() => window.__seen)) === 0 && (await page.inputValue("#search-input")) === "");
  await page.fill("#search-input", "lxner");
  await page.locator("[data-results]").waitFor();
  ok("typing opens them", true);
  // a song only Genius knows
  const genius = [{ genius_id: 1, title: "новая песня", artists: ["Lxner", "quiizzzmeow"], year: 2026, cover_url: null, track_id: null, in_library: false }];
  await page.route("**/ingest/genius?*", (r) => r.fulfill({ json: genius }));
  await page.route("**/ingest/options?*", (r) => r.fulfill({ json: [] }));
  let n = 0;
  const lib = await page.evaluate(() => fetch(window.hearth.coreUrl + "/library/tracks").then((r) => r.json()));
  const track = lib.find((t) => t.title === "Talent");
  await page.route("**/ingest/genius/listen", (r) => r.fulfill({ json: ++n < 3 ? { status: "loading", track: null, reason: null } : { status: "ready", track: { ...track, title: "новая песня", artists: ["Lxner"] }, reason: null } }));
  await page.fill("#search-input", "lxner - новая песня");
  const row = page.locator("[data-genius] .group").first();
  await row.waitFor();
  await row.locator("button").first().click();
  await page.locator("text=ищу звук, обычно").waitFor();
  ok("Genius ▶: says that it looks for the sound", true);
  await page.screenshot({ path: path.join(out, "genius.png") });
  await page.waitForFunction(() => window.__hearthPlayer().title === "новая песня" && window.__hearthPlayer().playing);
  ok("Genius ▶: it plays", true);
  // a release whose picture was Deezer's grey one
  const grey = "https://cdn-images.dzcdn.net/images/cover//1000x1000-000000-80-0-0.jpg";
  await page.route("**/releases/new", (r) => r.fulfill({ json: { items: [{ deezer_id: 1168040582, title: "SAME", artist: "dekma", cover: grey, cover_small: grey, release_date: "2026-12-25", record_type: "album", nb_tracks: 3, explicit: null }], updating: false, at: 1, failed: 0 } }));
  await page.reload();
  const card = page.locator("section", { hasText: "Новые релизы" }).locator(".group", { hasText: "SAME" }).first();
  await card.locator("img").waitFor();
  const src = await card.locator("img").getAttribute("src");
  ok("a release of today: its real cover is asked for", !!src && !src.includes("/cover//"), src?.slice(0, 80));
} finally {
  await app.close();
}
