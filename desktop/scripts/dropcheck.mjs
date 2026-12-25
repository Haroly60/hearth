// Owner 2026-12-25: a favourite dropped in its new place jumped for a moment, and so did the one above it. Every frame after the drop is looked
// at: «Любимое», the queue, a playlist. No row may be further from its last place than where it was when the mouse was let go.
// HEARTH_SILENT=1 HEARTH_DATA=<a COPY with favourites and a playlist> node scripts/dropcheck.mjs     (~30 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-drop-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.waitForTimeout(1000);
  if (!(await page.locator("nav [data-fav]").count())) await page.evaluate(() => document.querySelector("nav").click());
  await page.waitForSelector("nav [data-fav]");
  await page.waitForTimeout(1200);

  /** `rows`: a selector; `name`: what tells a row from the others */
  const drop = async (what, rows, from, to, x = 90) => {
    const box = async (i) => page.locator(rows).nth(i).boundingBox();
    const [a, b] = [await box(from), await box(to)];
    const dir = to > from ? 1 : -1;
    const names = () => page.$$eval(rows, (l) => l.map((e) => e.dataset.fav ?? e.innerText.replace(/\s+/g, " ").replace(/^\d+ | \d+:\d\d$/g, "")));
    const was = await names();
    await page.mouse.move(a.x + x, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + x, a.y + a.height / 2 + 12 * dir, { steps: 4 });
    await page.mouse.move(a.x + x, b.y + b.height / 2 + 4 * dir, { steps: 12 });
    await page.waitForTimeout(500);
    await page.evaluate((rows) => {
      window.__f = [];
      const t0 = performance.now();
      const look = () => {
        window.__f.push([Math.round(performance.now() - t0), Object.fromEntries([...document.querySelectorAll(rows)].map((e) => [e.dataset.fav ?? e.innerText.replace(/\s+/g, " ").replace(/^\d+ | \d+:\d\d$/g, ""), Math.round(e.getBoundingClientRect().top)]))]);
        if (performance.now() - t0 < 1200) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, rows);
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.waitForTimeout(1300);
    const f = await page.evaluate(() => window.__f);
    const [first, last] = [f[0][1], f.at(-1)[1]];
    const bad = {};
    for (const [ms, at] of f) for (const [n, y] of Object.entries(at)) if (n in last && n in first && Math.abs(y - last[n]) > Math.abs(first[n] - last[n]) + 3) (bad[n.slice(0, 30)] ??= []).push([ms, y - last[n]]);
    const now = await names();
    ok(`${what}: it has moved`, now[to] === was[from], now[to] === was[from] ? "" : [was.slice(0, 6), now.slice(0, 6)]);
    ok(`${what}: nothing jumps (${f.length} frames)`, !Object.keys(bad).length, Object.entries(bad).slice(0, 4).map(([n, l]) => `${n}: ${l.length} frames, ${JSON.stringify(l[0])}`));
  };
  if (!process.env.ONLY_LISTS) for (const [n, a, b] of [["up", 3, 1], ["down", 1, 3], ["up by one", 2, 1], ["down by one", 1, 2]]) await drop(`favourites, ${n}`, "nav [data-fav]", a, b);

  const core = await page.evaluate(() => window.hearth.coreUrl);
  const { id } = await page.evaluate(async (u) => {
    const send = async (p, body) => (await fetch(u + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const list = await send("/playlists", { name: "Проверка перетаскивания" });
    await send(`/playlists/${list.id}/items`, { track_ids: (await (await fetch(u + "/library/tracks")).json()).slice(0, 8).map((t) => t.id) });
    return list;
  }, core);
  await page.evaluate((id) => window.__hearthNav.go({ page: "playlist", id }), id);
  await page.waitForSelector("main .track-row");
  await page.waitForTimeout(800);
  for (const [n, a, b] of [["up", 3, 1], ["down", 1, 3]]) await drop(`playlist, ${n}`, "main .track-row", a, b);
  await page.locator("main .track-row").first().hover();
  await page.locator('main .track-row button[title="Играть"]').first().click();
  await page.waitForTimeout(1000);
  if (!(await page.locator("aside [data-row]").count())) await page.keyboard.press("q");
  await page.waitForTimeout(800);
  for (const [n, a, b] of [["up", 4, 2], ["down", 2, 4]]) await drop(`queue, ${n}`, "aside [data-row]:not(.drag-region)", a, b, 14);
} finally {
  await app.close();
}
