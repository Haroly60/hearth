// The places of «Расположение» (2026-12-07): search and «Поток» on «Главная», the wave's controls, the queue's side,
// the seek bar's width, the visualizer's cover. Screenshots + prints.
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir> node scripts/placecheck.mjs <outDir> [w h]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const [W, H] = [process.argv[3] ?? "1500", process.argv[4] ?? "950"];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-place-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button");
  try {
    const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === app.process().pid);
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), W]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), H]);
  } catch {
    /* not niri */
  }
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  // an empty `known` would bring the default blocks back: take the app's own
  await nav("Поток");
  await page.locator("button:has-text('Вид')").last().click();
  await page.locator("[data-flow-look] select").first().selectOption({ index: 0 });
  const setup = async (zones, ui = {}) => {
    await page.evaluate(([zones, ui]) => {
      const k = "hearth.layout.v1";
      const s = JSON.parse(localStorage.getItem(k) ?? '{"zones":{},"known":{}}');
      Object.assign(s.zones, zones);
      localStorage.setItem(k, JSON.stringify(s));
      localStorage.setItem("hearth.ui.v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("hearth.ui.v1") ?? "{}"), ...ui }));
    }, [zones, ui]);
    await page.reload();
    await page.waitForSelector("nav button");
    await page.waitForTimeout(2500);
  };
  const flow = (opts) => [{ id: "hero", opts }, { id: "history" }, { id: "discoveries", beside: true }];
  const home = [{ id: "search" }, { id: "flow", opts: { view: "full" } }, { id: "recent" }];
  const win = (o) => [{ id: "track", opts: { add: "beside", cover: "viz" } }, { id: "seek", opts: { width: o.seek } }];
  const player = (side) => [{ id: "quality" }, { id: "viz" }, { id: "lyrics", opts: { place: "center" } }, { id: "flow" }, { id: "volume" }, { id: "queue", opts: { side } }];

  await setup({ home, flow: flow({ view: "wave", panel: "center", panelBg: 40 }), window: win({ seek: 36 }), player: player("right") });
  const fits = () => page.evaluate(() => {
    const m = document.querySelector("main").getBoundingClientRect();
    const s = document.querySelector("[data-scene]").getBoundingClientRect();
    return { bottomOfFlow: Math.round(s.bottom), bottomOfPage: Math.round(m.bottom) };
  });
  console.log("home, search + flow:", await fits());
  await page.locator("[data-waves] button:has-text('Под меня')").click();
  await page.waitForTimeout(5000);
  await shot("1-home-center-queue-right");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("lxner", { delay: 40 });
  await page.waitForTimeout(2500);
  await shot("2-home-search");
  await page.keyboard.press("Escape");
  console.log("results after Esc:", await page.locator("[data-results]").count());
  // a new track with «+ в библиотеку»
  await page.evaluate(() => localStorage.setItem("hearth.flow", JSON.stringify({ novelty: 1 })));
  await setup({});
  await page.locator("[data-waves] button:has-text('Новинки')").click();
  const add = page.locator("button:has-text('+ в библиотеку')");
  for (let i = 0; i < 8 && !(await add.count()); i++) {
    await page.waitForTimeout(2500);
    if (!(await add.count())) await page.keyboard.press("Control+ArrowRight");
  }
  console.log("«+ в библиотеку»:", await add.count());
  await shot("2b-add-beside");
  await page.locator(".h-\\[84px\\] button[title^='Сейчас играет']").click();
  await page.waitForTimeout(1500);
  await page.locator("[data-np-bar] button", { hasText: "Вид" }).last().click();
  await page.locator('[aria-label="Обложка в центре"] button', { hasText: "Квадрат" }).click();
  await page.waitForTimeout(1200);
  await shot("3-viz-square");
  await page.locator('[aria-label="Стиль визуализатора"] button', { hasText: "Точки" }).click();
  await page.waitForTimeout(1200);
  await shot("4-viz-square-dots");
  await page.locator("[data-np-bar] button", { hasText: "Текст" }).click();
  await page.waitForTimeout(2500);
  await shot("5-lyrics");
  for (let i = 0; i < 6 && !(await page.locator("[data-line]").count()); i++) {
    await page.keyboard.press("Control+ArrowRight");
    await page.waitForTimeout(3000);
  }
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(1500);
  await shot("5b-lyrics-lines");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Space");
  for (const [view, panel, height] of [["sphere", "center", "fill"], ["sphere", "left", "peek"], ["cover", "center", "fill"]]) {
    await setup({ flow: flow({ view, panel, height, panelBg: 60 }), window: win({ seek: 50 }), player: player("left") }, { queueOpen: false });
    await nav("Поток");
    await page.waitForTimeout(2500);
    console.log(view, panel, height, await fits(), "panel:", await page.locator("[data-flow-panel]").count());
    await shot(`6-flow-${view}-${panel}-${height}`);
  }
  await page.locator("button:has-text('Настройки')").first().click();
  await page.locator("main button:has-text('Расположение')").first().click();
  const z = page.locator("[data-zone=window]");
  for (const b of await z.locator("button[title=Настроить]").all()) await b.click();
  await z.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot("7-editor");
} finally {
  await app.close();
}
