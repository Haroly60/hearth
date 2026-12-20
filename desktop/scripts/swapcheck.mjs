// «Не та версия» → «Проверить» → «Выбрать самому» → «Взять» while the track plays: the player goes on in the new
// file, the library row shows it, the card shows on «Проверить» too (owner 2026-12-10).
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir> node scripts/swapcheck.mjs <outDir> [filter] [title]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const [filter, title] = [process.argv[3] ?? "Clonnex", process.argv[4] ?? "СВО"];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-swap-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const core = await page.evaluate(() => window.hearth.coreUrl);
  const get = (p, init) => page.evaluate(([u, i]) => fetch(u, i).then((r) => r.json()), [core + p, init]);
  const post = (p, body) => get(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const player = () => page.evaluate(() => window.__hearthPlayer());
  for (const c of await get("/complaints")) await post(`/complaints/${c.id}/close`);

  await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
  await page.locator("input[placeholder='Найти в библиотеке']").fill(filter);
  const row = page.locator(".track-row", { hasText: title }).first();
  await row.locator("span", { hasText: title }).first().waitFor();
  await row.locator("span.text-right").last().click(); // the time: empty space of the row
  await page.waitForTimeout(4000);
  const p0 = await player();
  console.log("playing:", p0);
  const tid = (await get("/library/tracks")).find((t) => t.title === title && t.artists.join().toLowerCase().includes(filter.toLowerCase())).id;

  // a complaint and its own search (it may already replace the file)
  await post(`/tracks/${tid}/complaint`, { kind: "wrong" });
  let c;
  const t0 = Date.now();
  do {
    await page.waitForTimeout(1500);
    c = (await get("/complaints")).find((x) => x.track_id === tid);
  } while (c?.status === "searching" && Date.now() - t0 < 300_000);
  console.log("search:", c.status, c.message, "versions:", c.versions.length);
  const p1 = await player();
  console.log("after search:", p1.file, p1.positionMs, p1.durationMs);

  // by hand, on «Проверить»: a version that is not the file in place
  await page.evaluate(() => window.__hearthNav.go({ page: "review" }));
  await page.locator("[data-complaint-row] button:has-text('Выбрать самому')").first().click();
  const before = (await get("/library/tracks")).find((t) => t.id === tid);
  // another length than what plays now: the swap shows in the player's duration
  const k = c.versions.findIndex((v) => v.duration_ms && Math.abs(v.duration_ms - p1.durationMs) > 5000 && !v.key.endsWith(":1969188443"));
  const pick = c.versions[k];
  console.log("pick:", pick.key, pick.duration_ms);
  await page.locator("[data-complaint-row] button:text-is('Взять')").nth(k).click();
  const t1 = Date.now();
  do {
    await page.waitForTimeout(1000);
    c = (await get("/complaints")).find((x) => x.track_id === tid);
  } while (c?.status === "searching" && Date.now() - t1 < 120_000);
  await page.waitForTimeout(2500);
  const p2 = await player();
  const after = (await get("/library/tracks")).find((t) => t.id === tid);
  console.log("pick result:", c.status, c.message, Math.round((Date.now() - t1) / 1000), "s");
  console.log("file:", before.file, "→", after.file, "| player file:", p2.file, "pos", p2.positionMs, "dur", p2.durationMs, "playing", p2.playing);
  console.log("card on review:", await page.locator("[data-complaint-ask]").count());
  await shot("1-review");
  await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
  await page.waitForTimeout(800);
  console.log("library row:", (await page.locator(".track-row", { hasText: title }).first().innerText()).replace(/\n/g, " | "));
  await shot("2-library");
} finally {
  await app.close();
}
