// «Главная» of both built-in interfaces at several widths: no holes, the lists scroll sideways, the queue opens on the
// right, rename by the right click, colours stay. HEARTH_DATA=<COPY of the data dir> node scripts/homecheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "home-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
fs.rmSync(path.join(process.env.HEARTH_DATA, "ui-state.json"), { force: true }); // a new install
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-home-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("text=Новые релизы", { timeout: 240_000 });
  const cdp = await page.context().newCDPSession(page);
  const size = async (width, height) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await page.waitForTimeout(700);
  };
  const go = async (r) => {
    await page.evaluate((x) => window.__hearthNav.go(x), r);
    await page.waitForTimeout(700);
  };
  const shots = async (n) => {
    for (const [w, h] of [[2560, 1440], [1920, 1165], [1920, 1080], [1280, 800], [960, 1150]]) {
      await size(w, h);
      await page.waitForLoadState("networkidle").catch(() => {});
      await page.screenshot({ path: path.join(out, `${n}-${w}x${h}.png`) });
      // what can be scrolled must show something: more than the space under the last block
      const extra = await page.evaluate(() => {
        const m = document.querySelector("main");
        return { scroll: m.scrollHeight - m.clientHeight, blank: parseFloat(getComputedStyle(document.querySelector("[data-home]")).paddingBottom) };
      });
      ok(`${n} ${w}×${h}: no empty scrolling`, extra.scroll === 0 || extra.scroll > extra.blank, JSON.stringify(extra));
      const tiles = await page.locator("[data-recent-tiles] > div").evaluateAll((l) => l.map((e) => e.getBoundingClientRect().top));
      ok(`${n} ${w}: 12 tiles, full rows`, tiles.length === 12 && tiles.filter((y) => y === tiles.at(-1)).length === tiles.filter((y) => y === tiles[0]).length, `${tiles.filter((y) => y === tiles[0]).length} in a row`);
      await page.evaluate(() => document.querySelector("main").scrollTo(0, 1e6));
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(out, `${n}-${w}x${h}-end.png`) });
      await page.evaluate(() => document.querySelector("main").scrollTo(0, 0));
    }
    await size(1920, 1080);
  };
  const titles = () => page.locator("main h2").allInnerTexts();
  console.log("simple:", (await titles()).join(" | "));
  ok("the slider is on «Поток»", (await page.locator("[data-home-novelty]").count()) === 1);
  ok("visualizer, «Поток», text in the player", (await page.locator("button[title*='изуализатор']").count()) > 0 && (await page.locator("button[title*='оток по этому']").count()) > 0 && (await page.locator("button[title*='Текст']").count()) > 0);
  await shots("simple");
  const next = page.locator("main button[title='Листать дальше']");
  ok("there is something to scroll", (await next.count()) === 2, String(await next.count()));
  if (process.argv[3] === "variants") {
    // the same page with «Недавно играло» / everything as a grid of two rows
    for (const [n, ids] of [["grid-recent", ["recent"]], ["grid-all", ["recent", "new-releases", "top-artists"]]]) {
      await page.evaluate((list) => {
        const l = JSON.parse(localStorage.getItem("hearth.layout.v1"));
        for (const i of l.zones.home) if (list.includes(i.id)) i.opts = { ...i.opts, view: "grid", rows: 2 };
        localStorage.setItem("hearth.layout.v1", JSON.stringify(l));
        localStorage.setItem("hearth.look.active", "x");
      }, ids);
      await page.reload();
      await page.waitForSelector("text=Новые релизы");
      await page.waitForTimeout(800);
      await shots(n);
    }
    await app.close();
    process.exit();
  }
  // the slider does not start the wave
  await page.locator("[data-home-novelty] input").focus();
  await page.keyboard.press("ArrowRight");
  ok("the slider moves, nothing starts", (await page.evaluate(() => JSON.parse(localStorage.getItem("hearth.flow") ?? "{}").novelty)) > 0.3 && !(await page.evaluate(() => window.__hearthPlayer())).queue);
  // the queue, right, in both
  const right = async () => {
    const closed = page.locator("button[title='Очередь (Q)']");
    if (await closed.count()) await closed.click();
    await page.waitForTimeout(500);
    const q = await page.locator("aside", { hasText: "Очередь" }).first().boundingBox();
    const m = await page.locator("main").boundingBox();
    return q.x > m.x;
  };
  ok("the queue opens on the right (simple)", await right());
  await go({ page: "settings" });
  const heads = await page.locator("main h2").allInnerTexts();
  ok("settings: first the program, then the interface", heads[0].startsWith("Программа") && heads[1].startsWith("Интерфейс"), heads.slice(0, 3).join());
  await page.screenshot({ path: path.join(out, "settings.png") });
  const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--h-accent"));
  const was = await accent();
  await page.locator("[data-looks] [role=radio]", { hasText: "Базовый" }).click();
  await page.waitForTimeout(700);
  ok("the colours stay", (await accent()) === was);
  ok("the queue opens on the right (base)", await right());
  await page.locator("[data-looks] button", { hasText: "Сохранить копию" }).click();
  await page.locator("[data-looks] form input").fill("Проба");
  await page.keyboard.press("Enter");
  await page.locator("[data-look='Проба']").click({ button: "right" });
  await page.screenshot({ path: path.join(out, "rename.png") });
  await page.locator("[data-look-menu] button", { hasText: "Переименовать" }).click();
  await page.locator("[data-looks] form input").fill("Вечер");
  await page.keyboard.press("Enter");
  ok("renamed by the right click", (await page.locator("[data-look='Вечер']").count()) === 1);
  await go({ page: "home" });
  await page.locator("button[title='Скрыть очередь (Q)']").first().click();
  await page.waitForSelector("text=Топ исполнителей");
  console.log("base:", (await titles()).join(" | "));
  await shots("base");
} finally {
  await app.close();
}
