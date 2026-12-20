// What is said while a wave is being picked, and the pairs of «Расположение» dragged with the mouse. Screenshots + prints.
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir> node scripts/waitcheck.mjs <outDir>
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-wait-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button");
  // niri gives a tiled window its own size
  const size = (w, h) => {
    try {
      const win = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === app.process().pid);
      if (!win.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(win.id)]);
      execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(win.id), String(w)]);
      execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(win.id), String(h)]);
    } catch {
      /* not niri */
    }
  };
  size(1500, 950);
  await page.waitForTimeout(1500);
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  const note = () => page.locator("[data-scene] [role=status]").innerText();
  const toast = page.locator("text=Не получилось собрать волну");

  // 1. the first mood wave: measuring the library
  await nav("Поток");
  await page.waitForSelector("canvas");
  await page.waitForTimeout(1500);
  const t0 = Date.now();
  await page.locator("[data-waves] button:has-text('Спокойное')").click();
  let was = null;
  while (Date.now() - t0 < 25_000) {
    const n = await note();
    if (n !== was) console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s: ${n || "—"}`);
    if (n.includes("Слушаю") && !was?.includes("Слушаю")) await shot("1-listening");
    was = n;
    if (!n && Date.now() - t0 > 1500) break;
    await page.waitForTimeout(150);
  }
  // 2. slow, then broken, from another page
  await page.route("**/flow/next", async (r) => {
    await new Promise((ok) => setTimeout(ok, 6500));
    await r.abort();
  });
  await page.locator("[data-waves] button:has-text('Под меня')").click();
  await page.waitForTimeout(1000);
  await shot("2-picking");
  await nav("Главная");
  await page.waitForTimeout(400);
  await shot("3-picking-home");
  await page.waitForTimeout(4200);
  await shot("4-long-home");
  await toast.waitFor();
  await shot("5-failed");
  await page.unroute("**/flow/next");
  await page.locator("button:has-text('Повторить')").first().click();
  await page.waitForTimeout(3000);
  console.log("failed note after «Повторить»:", await toast.count());

  // 3. pairs
  await page.keyboard.press("Space");
  await nav("Поток");
  await page.waitForTimeout(800);
  const pair = page.locator("[data-pair]");
  await pair.first().scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(900);
  await shot("6-flow-pair");
  await page.locator("button:has-text('Настройки')").first().click();
  await page.locator("main button:has-text('Расположение')").first().click();
  const zone = page.locator("[data-zone=home]");
  await zone.scrollIntoViewIfNeeded();
  await zone.locator("button:has-text('Добавить')").click();
  await zone.locator("button:has-text('Топ треков')").click();
  await zone.locator("button:has-text('Закрыть')").click();
  const rows = () => zone.evaluate((z) => [...z.querySelectorAll("[data-cell]")].map((c) => [c.dataset.cell, Math.round(c.getBoundingClientRect().top)]).reduce((a, [id, t]) => (a.at(-1)?.t === t ? (a.at(-1).s += `+${id}`) : a.push({ t, s: id }), a), []).map((r) => r.s).join(" "));
  const drag = async (id, to, fx, fy, name) => {
    const g = await zone.locator(`[data-cell=${id}] button[title=Перетащить]`).boundingBox();
    await page.mouse.move(g.x + 8, g.y + 8);
    await page.mouse.down();
    await page.mouse.move(g.x + 14, g.y + 14, { steps: 3 });
    const b = await zone.locator(`[data-cell=${to}]`).boundingBox();
    await page.mouse.move(b.x + b.width * fx, b.y + b.height * fy, { steps: 12 });
    await page.waitForTimeout(150);
    await shot(name);
    await page.mouse.up();
    await page.waitForTimeout(200);
    console.log(`${name}: ${await rows()}`);
  };
  console.log("start:", await rows());
  await drag("top-tracks", "top-artists", 0.8, 0.5, "7-beside");
  await drag("top-artists", "top-tracks", 0.5, 0.5, "8-swap");
  await drag("top-artists", "recent", 0.5, 0.95, "9-out");
  await drag("top-tracks", "top-artists", 0.2, 0.5, "10-beside-left");
  await zone.locator("[data-cell=top-artists] button[title=Настроить]").click();
  await page.waitForTimeout(200);
  await shot("11-options");
  await nav("Главная");
  await page.waitForTimeout(800);
  await pair.first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  await shot("12-home-pair");
  size(900, 900);
  await page.waitForTimeout(1200);
  console.log("window", await page.evaluate(() => [innerWidth, innerHeight]));
  await shot("13-home-narrow");
} finally {
  await app.close();
}
