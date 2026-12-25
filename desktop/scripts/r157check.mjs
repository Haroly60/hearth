// Round 157 (owner 2026-12-25): names are links everywhere the playing track stands: the visualizer, the lyrics, the queue, the bar. The title →
// the album, an artist → their page, a right click → the menu of what is under it.
// HEARTH_SILENT=1 HEARTH_DATA=<a COPY; ids.json: tracks with an album, several artists and a file> node scripts/r157check.mjs <out dir>   (~30 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const ids = JSON.parse(fs.readFileSync(path.join(process.env.HEARTH_DATA, "ids.json"), "utf8"));
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r157-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.waitForTimeout(800);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950)); // narrow: the lyrics are alone on the page
  const id = await page.evaluate(async (ids) => {
    const send = async (p, body) => (await fetch(window.hearth.coreUrl + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const l = await send("/playlists", { name: "Ссылки" });
    await send(`/playlists/${l.id}/items`, { track_ids: ids });
    return l.id;
  }, ids);
  await page.evaluate((id) => window.__hearthNav.go({ page: "playlist", id }), id);
  await page.locator("main .track-row").first().hover();
  await page.locator('main .track-row button[title="Играть"]').first().click();
  await page.waitForFunction(() => window.__hearthPlayer().playing);
  const st = () => page.evaluate(() => window.__hearthPlayer());
  if (!(await page.locator("aside [data-row] .cursor-grab").count())) await page.keyboard.press("q");
  const h1 = () => page.locator("main h1").first().innerText();
  const full = page.locator("div.absolute.inset-0.z-30");
  const menu = page.locator("div.fixed.z-50").first();
  const menuText = async () => (await menu.isVisible().catch(() => false)) ? (await menu.innerText()).replace(/\n/g, " | ") : "";
  const back = () => page.evaluate((id) => window.__hearthNav.go({ page: "playlist", id }), id);

  // the box a name is in, and what a click and a right click on it do
  const names = async (what, box, openIt) => {
    await openIt();
    const now = await st();
    const title = box().locator("button.title-link").first();
    const artists = box().locator("button.hover\\:underline");
    await title.click({ button: "right" });
    await page.waitForTimeout(150);
    const a = await menuText();
    await page.screenshot({ path: path.join(out, `${what}-menu.png`) });
    ok(`${what}: right click on the title, the track's menu`, /В плейлист|плейлист/i.test(a) && /альбом/i.test(a), a.slice(0, 160));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    ok(`${what}: Esc closes the menu, not what is under it`, !(await menuText()) && (await title.isVisible()));
    const name = await artists.nth(1).innerText();
    await artists.nth(1).click({ button: "right" });
    await page.waitForTimeout(150);
    const b = await menuText();
    ok(`${what}: right click on an artist, their menu`, !!b && b !== a && b.includes("исполнител"), b.slice(0, 160));
    await page.keyboard.press("Escape");
    await artists.nth(1).click();
    await page.waitForTimeout(700);
    ok(`${what}: click on the second artist, their page`, (await h1()).toLowerCase() === name.toLowerCase() && !(await full.count()), [name, await h1()]);
    await back();
    await openIt();
    const album = await title.getAttribute("title");
    await title.click();
    await page.waitForTimeout(700);
ok(`${what}: click on the title, the album`, `К альбому «${await h1()}»` === album && !(await full.count()), [album, await h1()]);
    ok(`${what}: the same track plays on`, (await st()).title === now.title && (await st()).playing);
    await back();
    await page.waitForTimeout(400);
  };
  await names("visualizer", () => full, async () => { await page.keyboard.press("v"); await page.locator("div.h-\\[84px\\] button[title^='Визуализатор (']").click({ timeout: 800 }).catch(() => {}); await full.waitFor(); });
  await names("lyrics", () => page.locator("[data-lyrics-page]"), async () => { await page.locator("div.h-\\[84px\\] button[title^='Текст']").first().click(); await page.locator("[data-lyrics-page]").waitFor(); });
  await names("queue", () => page.locator("aside [data-row]:has(.cursor-grab)").nth(2), async () => {});
  await names("bar", () => page.locator("div.h-\\[84px\\]"), async () => {});
  const row = page.locator("aside [data-row]:has(.cursor-grab)").nth(2);
  await page.screenshot({ path: path.join(out, "queue.png") });
  const was = await st();
  await row.locator("img, svg").nth(1).click();
  await page.waitForTimeout(1200);
  ok("queue: a click beside the names still plays the row", (await st()).index !== was.index, [was.index, (await st()).index]);
} finally {
  await app.close();
}
