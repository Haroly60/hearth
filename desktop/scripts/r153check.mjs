// Round 153 (owner 2026-12-25): «Любимое» is dragged by hand and stays so; what the app did with the slider is not said where the artists are.
// HEARTH_SILENT=1 HEARTH_DATA=<a COPY with favourites and some tracks> node scripts/r153check.mjs <out dir>     (~20 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r153-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  // a narrow window folds the sidebar to icons: a click on its empty place unfolds it, then it takes no clicks for a second
  if (!(await page.locator("nav [data-fav]").count())) {
    await page.waitForTimeout(800);
    if (!(await page.locator("nav [data-fav]").count())) await page.evaluate(() => document.querySelector("nav").click());
  }
  await page.waitForSelector("nav [data-fav]");
  await page.waitForTimeout(1200);
  const list = () => page.$$eval("nav [data-fav]", (l) => l.map((e) => e.dataset.fav));
  const drag = async (from, to) => {
    const a = await page.locator(`nav [data-fav="${from}"]`).boundingBox();
    const b = await page.locator(`nav [data-fav="${to}"]`).boundingBox();
    await page.mouse.move(a.x + 90, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 90, a.y + a.height / 2 + (b.y > a.y ? 12 : -12), { steps: 4 });
    await page.mouse.move(b.x + 90, b.y + b.height / 2 + (b.y > a.y ? 4 : -4), { steps: 12 });
    await page.waitForTimeout(250);
    if (from === first[0]) await page.screenshot({ path: path.join(out, "drag.png") });
    await page.mouse.up();
    await page.waitForTimeout(700);
  };
  const first = await list();
  ok("enough to drag", first.length >= 3, first);
  const at = () => page.evaluate(() => document.querySelector("main h1")?.textContent ?? "");
  const here = await at();
  await drag(first[0], first[2]);
  const want = [first[1], first[2], first[0], ...first.slice(3)];
  ok("the first one dragged under the third", (await list()).join() === want.join(), await list());
  ok("a drag does not open the page", (await at()) === here, await at());
  const last = want.at(-1);
  await drag(last, want[0]);
  const want2 = [last, ...want.slice(0, -1)];
  ok("the last one (another kind) dragged to the top", (await list()).join() === want2.join(), await list());
  await page.reload();
  await page.waitForSelector("nav [data-fav]");
  await page.waitForTimeout(500);
  ok("the same after a restart of the window", (await list()).join() === want2.join());
  await page.locator("nav button", { hasText: /^Исполнители$/ }).last().click();
  await page.waitForTimeout(200);
  const arts = await list();
  await drag(arts.at(-1), arts[0]);
  ok("dragged within a filter", (await list()).join() === [arts.at(-1), ...arts.slice(0, -1)].join(), await list());
  await page.locator("nav button", { hasText: /^Исполнители$/ }).last().click();
  ok("nobody is lost in the whole list", (await list()).slice().sort().join() === first.slice().sort().join());
  await page.locator(`nav [data-fav="${arts[0]}"] button`).first().click({ position: { x: 100, y: 20 } });
  await page.waitForTimeout(600);
  ok("a click still opens", (await at()) !== here, await at());

  // the wave by a small artist moves the slider: said on the stage, while the bar goes on naming the artists
  await page.evaluate(() => window.__hearthNav.go({ page: "artist", name: "Clonnex" }));
  await page.locator("main h1", { hasText: "Clonnex" }).waitFor();
  await page.locator("main button", { hasText: /^Поток/ }).first().click();
  const bar = () => page.evaluate(() => [...document.querySelectorAll("div")].find((d) => d.className?.includes?.("h-[84px]")).innerText.replace(/\n/g, " | "));
  await page.locator("nav button", { hasText: "Главная" }).click();
  let said = "";
  const bars = new Set();
  for (let i = 0; i < 60; i++) {
    said ||= await page.evaluate(() => document.querySelector("main").innerText.match(/.*нового теперь \d+%/)?.[0] ?? "");
    bars.add((await bar()).split(" | ").slice(0, 2).join(" | "));
    if (said && i % 10 === 0) await page.screenshot({ path: path.join(out, "wave.png") });
    await page.waitForTimeout(150);
  }
  ok("the stage says the slider has moved", !!said, said);
  ok("the bar never does", ![...bars].some((b) => /теперь|Круг:/.test(b)), [...bars]);
} finally {
  await app.close();
}
