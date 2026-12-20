// «Поделиться»: a playlist too long for one message, from one Hearth to another. Nothing is downloaded: «Добавить» is not pressed.
// HEARTH_DATA=<COPY with ≥ 600 tracks> FRIEND_DATA=<an empty data dir> node scripts/sharelong.mjs <outDir>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const { HEARTH_DATA, FRIEND_DATA } = process.env;
if (!HEARTH_DATA || !FRIEND_DATA) throw new Error("set HEARTH_DATA and FRIEND_DATA");
const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
async function open(data) {
  const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-share-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_DATA: data, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR", e.message));
  await page.waitForFunction(() => !!window.__hearthNav, null, { timeout: 90_000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => void (navigator.clipboard.writeText = async (t) => void (window.__clip = t)));
  return { app, page, go: (r) => page.evaluate((r) => window.__hearthNav.go(r), r), shot: (n) => page.screenshot({ path: path.join(out, `${n}.png`) }) };
}
const parts = [];
{
  const { app, page, go, shot } = await open(HEARTH_DATA);
  const id = await page.evaluate(async () => {
    const f = async (m, p, b) => (await fetch(window.hearth.coreUrl + p, { method: m, headers: { "Content-Type": "application/json" }, body: b && JSON.stringify(b) })).json();
    const { id } = await f("POST", "/playlists", { name: "Большой" });
    await f("POST", `/playlists/${id}/items`, { track_ids: (await f("GET", "/library/tracks")).slice(0, 600).map((t) => t.id) });
    return id;
  });
  await go({ page: "playlist", id });
  await page.waitForTimeout(1500);
  // the right click on the page's header, and the playlist of «Любимое» in the sidebar
  await page.locator("main h1", { hasText: "Большой" }).click({ button: "right" });
  await page.waitForTimeout(300);
  await shot("1-menu");
  await page.locator("button", { hasText: "Скопировать ссылку" }).click();
  await page.waitForSelector("text=Скопирована часть 1");
  await shot("2-part");
  for (;;) {
    parts.push(await page.evaluate(() => window.__clip));
    const next = page.locator("button", { hasText: "Скопировать часть" });
    if (!(await next.count())) break;
    await next.click();
    await page.waitForFunction((was) => window.__clip !== was, parts.at(-1));
    await page.waitForTimeout(300);
  }
  await shot("3-last");
  console.log("parts:", parts.map((p) => p.length).join(", "));
  await app.close();
}
{
  const { app, page, go, shot } = await open(FRIEND_DATA);
  await go({ page: "search" });
  await page.waitForTimeout(500);
  await page.fill("#search-input", parts.join("\n").replace(/\n/g, ""));
  const t = Date.now();
  await page.waitForSelector("text=Узнаю названия");
  await page.waitForTimeout(5000);
  await shot("4-names");
  await page.waitForSelector("button:has-text('Добавить к себе'):not([disabled])", { timeout: 300_000 });
  console.log("names:", Math.round((Date.now() - t) / 1000), "s; rows:", await page.locator("[data-shared-row]").count());
  await shot("5-ready");
  await app.close();
}
