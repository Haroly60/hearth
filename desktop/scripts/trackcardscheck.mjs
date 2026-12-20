// ПКМ по треку библиотеки (не в караоке) → «Не та версия…»: проверка на цензуру («Не уверен, проверь сам») и жалоба — карточка хода и ответа. REAL searches.
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir, absolute paths in files.path_rel rewritten> node scripts/trackcardscheck.mjs <outDir> <track title to check> <title to complain about>   (KIND=other: «Другое» instead of «Цензура»)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [outArg, checkTitle, wrongTitle] = process.argv.slice(2);
const out = path.resolve(outArg);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-cards-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const core = await page.evaluate(() => window.hearth.coreUrl);
  const get = (p, init) => page.evaluate(([u, i]) => fetch(u, i).then((r) => r.json()), [core + p, init]);
  for (const c of await get("/complaints")) await get(`/complaints/${c.id}/close`, { method: "POST" });
  const tracks = await get("/library/tracks");
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const menu = async (title, item) => {
    const t = tracks.find((x) => x.title === title);
    await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), t.album_id);
    const row = page.locator("main").getByText(title, { exact: true }).last();
    await row.click({ button: "right" });
    await page.waitForTimeout(200);
    await shot(`menu-${item.slice(0, 2)}`);
    await page.locator(`button:has-text("${item}")`).last().click();
    return t;
  };
  /** every text the card shows, until it stops being a wait */
  const follow = async (sel, wait, limit = 400) => {
    const t0 = Date.now();
    let was = "";
    for (;;) {
      const text = (await page.locator(sel).allInnerTexts()).join(" | ").replace(/\n+/g, " / ");
      if (text !== was) console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)} s:`, (was = text) || "(nothing)");
      if (text && !wait.test(text)) return;
      if (Date.now() - t0 > limit * 1000) return console.log("  timeout");
      await page.waitForTimeout(400);
    }
  };
  console.log("check:", checkTitle);
  const t = await menu(checkTitle, "Не та версия…");
  await page.locator("[data-complaint] button:has-text('Цензура')").click();
  await page.locator("[data-complaint] button:has-text('Не уверен')").click();
  await page.waitForTimeout(700);
  await shot("1-checking");
  await follow("[data-check-card]", /Проверяю/);
  await shot("2-result");
  console.log("file swapped:", (await get("/library/tracks")).find((x) => x.id === t.id).file !== t.file);
  await page.locator("[data-check-card] button[title='Закрыть']").click();

  console.log("wrong version:", wrongTitle);
  await menu(wrongTitle, "Не та версия…");
  if (process.env.KIND === "other") {
    await page.locator("[data-complaint] button:has-text('Другое')").click();
    await page.locator("[data-complaint] button:has-text('Искать другую')").click();
  } else {
    await page.locator("[data-complaint] button:has-text('Цензура')").click();
    await page.locator("[data-complaint] button:has-text('Не важно')").click();
  }
  await page.waitForTimeout(700);
  await shot("3-searching");
  // left the page meanwhile: the card stays
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  await follow("[data-complaint-search], [data-complaint-ask], [data-complaint-none]", /Ищу другую/);
  await shot("4-answer");
  const listen = page.locator("[data-complaint-ask] button:has-text('Послушать')");
  if (await listen.count()) {
    await listen.click();
    await page.waitForTimeout(2000);
    console.log("player:", JSON.stringify(await page.evaluate(() => window.__hearthPlayer())));
    await shot("5-listen");
  }
} finally {
  await app.close();
}
