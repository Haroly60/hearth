// «Поток» against a track that is still loading, and the «Знакомое / Новое» slider while the wave plays (2026-12-08).
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir, absolute paths in files.path_rel rewritten> node scripts/flowprioritycheck.mjs [song to search]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const song = process.argv[2] ?? "The Weeknd Blinding Lights";
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-prio-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  const portions = [];
  page.on("response", async (r) => {
    if (r.url().endsWith("/flow/next")) portions.push({ novelty: r.request().postDataJSON().novelty, tracks: (await r.json().catch(() => null))?.tracks ?? [] });
    if (r.url().includes("/listen/prepare")) last = (await r.json().catch(() => []))[0]?.status;
  });
  let last = null;
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  const player = () => page.evaluate(() => JSON.parse(localStorage.getItem("hearth.player.v1") ?? "{}"));
  const said = async (what) => {
    const p = await player();
    console.log(what, "→", p.context?.source, `«${p.context?.name}», ahead ${p.queue.length - 1 - p.index}`);
  };
  await nav("Поток");
  await page.locator("[data-waves] button:has-text('Под меня')").click();
  await page.waitForSelector("button[title=Текст]:not([disabled])");
  await page.waitForTimeout(2000);
  await said("wave");

  for (const v of [1, 0, 0.5]) {
    const n = portions.length;
    const before = (await player()).queue;
    const t0 = Date.now();
    await page.evaluate((x) => {
      const el = [...document.querySelectorAll("main input[type=range]")].find((i) => i.step === "0.05");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(x));
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, v);
    while (portions.length === n && Date.now() - t0 < 8000) await page.waitForTimeout(50);
    const ms = Date.now() - t0;
    await page.waitForTimeout(1200);
    const p = await player();
    const got = portions[n]?.tracks ?? [];
    const ahead = p.queue.slice(p.index + 1);
    console.log(`slider ${v}: new portion after ${ms} ms, new ${got.filter((t) => t.preview).length} of ${got.length}; ahead = the portion: ${ahead.slice(0, got.length).join() === got.map((t) => t.id).join()}; current kept: ${p.queue[p.index] === before[p.index]}`);
  }

  // the owner's case: a wave, then a track that is not here yet, then «Поток» again
  await nav("Поиск");
  await page.fill("#search-input", song);
  await page.locator("[data-song] button[title='Слушать целиком, не добавляя']").first().click();
  await page.waitForTimeout(1500);
  console.log("asked for the track, status:", last);
  await nav("Поток");
  await page.locator("[data-scene]").first().click();
  await page.waitForTimeout(1500);
  await said("«Поток» pressed");
  await page.waitForTimeout(45_000);
  await said("45 s later");
  console.log("bar:", (await page.evaluate(() => document.body.innerText.slice(-160))).replace(/\n/g, " | "));
} finally {
  await app.close();
}
