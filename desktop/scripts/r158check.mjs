// Round 158 (owner 2026-12-25): right click on an artist in a list of tracks; an album page of a track that is here from «Поток» (it said «не найден»
// while the track played, and looked for it again); nothing turns on every frame while something is downloaded.
// HEARTH_SILENT=1 HEARTH_DATA=<a COPY; ids.json: tracks with several artists and a file; talk.json: {tid, iid}: Dmtboy «TALK» as a cached find and a
// failed search for it> node scripts/r158check.mjs <out dir>     (~30 s, Deezer is asked)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const read = (f) => JSON.parse(fs.readFileSync(path.join(process.env.HEARTH_DATA, f), "utf8"));
const [ids, talk] = [read("ids.json"), read("talk.json")];
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r158-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950));
  await page.evaluate(({ iid }) => {
    localStorage.setItem("hearth.albumAdds", JSON.stringify({ "dz:648049651": [iid] }));
    localStorage.setItem("hearth.albumAddsByTrack", JSON.stringify({ "dz:648049651": { 3015753581: iid } }));
  }, talk);
  const st = () => page.evaluate(() => window.__hearthPlayer());
  const menu = page.locator("div.fixed.z-50").first();
  const menuText = async () => (await page.waitForTimeout(150), (await menu.count()) ? (await menu.innerText()).replace(/\n/g, " | ") : "");

  const album = () => page.evaluate(() => window.__hearthNav.go({ page: "dzalbum", id: 648049651, title: "BUTTHURT" }));
  await album();
  const row = page.locator("main .group", { hasText: "TALK" }).first();
  await row.waitFor();
  await row.click({ position: { x: 90, y: 20 } });
  await page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 500, null, { timeout: 20_000 });
  ok("«TALK» plays from the cache", /talk/i.test((await st()).title), await st());
  await page.mouse.move(800, 90);
  await page.waitForTimeout(1200);
  const text = (await page.locator("main").innerText()).replace(/\n/g, " ");
  await page.screenshot({ path: path.join(out, "album.png") });
  ok("its album does not say it was not found", !/не найден|не нашлось|искать снова/i.test(text), text.slice(0, 220));
  let asked = 0;
  page.on("request", (r) => r.method() === "POST" && /\/ingest$/.test(new URL(r.url()).pathname) && asked++);
  await row.hover();
  await row.locator("button", { hasText: /добавить|искать снова/i }).first().click();
  await page.mouse.move(800, 90); // under the pointer the mark gives way to the buttons
  await page.waitForTimeout(2500);
  ok("«добавить»: in the library, nothing was looked for", /в библиотеке/.test(await row.innerText()) && !asked, [asked, (await row.innerText()).replace(/\n/g, " ")]);
  ok("and it plays on", (await st()).playing && /talk/i.test((await st()).title));

  const id = await page.evaluate(async (ids) => {
    const send = async (p, body) => (await fetch(window.hearth.coreUrl + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const l = await send("/playlists", { name: "ПКМ" });
    await send(`/playlists/${l.id}/items`, { track_ids: ids });
    return l.id;
  }, ids);
  for (const w of [1500, 900]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 950), w);
    await page.evaluate((id) => window.__hearthNav.go({ page: "playlist", id }), id);
    await page.waitForTimeout(700);
    const r = page.locator("main .track-row").nth(1);
    const a = r.locator("button.hover\\:underline[data-hit]").first();
    const name = await a.innerText();
    await a.click({ button: "right" });
    ok(`${w} px: right click on an artist, their menu`, (await menuText()).includes(`Только ${name}`), await menuText());
    await page.keyboard.press("Escape");
    await r.locator(".credit-title").click({ button: "right" });
    ok(`${w} px: on the title, the track's`, (await menuText()).includes("Поток по треку"));
    await page.keyboard.press("Escape");
    await page.locator("main .track-row").nth(0).click({ modifiers: ["Control"], position: { x: 20, y: 10 } });
    await r.click({ modifiers: ["Control"], position: { x: 20, y: 10 } });
    await a.click({ button: "right" });
    ok(`${w} px: two are selected, the menu of both`, !(await menuText()).includes("Только") && !!(await menuText()), (await menuText()).slice(0, 80));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await a.click();
    await page.waitForTimeout(600);
    ok(`${w} px: a click still opens the page`, (await page.locator("main h1").first().innerText()).toLowerCase() === name.toLowerCase());
  }
  const spin = await page.evaluate(() => {
    const s = document.body.appendChild(Object.assign(document.createElement("span"), { className: "animate-spin h-3 w-3" }));
    const t = getComputedStyle(s).animationTimingFunction;
    s.remove();
    return t;
  });
  ok("the waiting circle turns in steps", spin.startsWith("steps("), spin);
} finally {
  await app.close();
}
