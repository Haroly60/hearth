// «Недавно играло» в виде ленты: клик по треку открывает его альбом, ▶ играет; поиск на страницах называется поиском.
// HEARTH_DATA=<COPY of the data dir> node scripts/clickcheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "click-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-click-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const kind = () => page.getByRole("button", { name: "Волна по альбому" }).isVisible(); // only the album page has it
  const player = () => page.evaluate(() => window.__hearthPlayer());
  // the «Лента» view of «Недавно играло» (Настройки → «Расположение»)
  await page.evaluate(() => {
    const v = JSON.parse(localStorage.getItem("hearth.layout.v1") ?? "{}");
    v.zones = v.zones ?? {};
    const home = v.zones.home ?? [{ id: "recent" }];
    const it = home.find((x) => x.id === "recent") ?? (home.push({ id: "recent" }), home.at(-1));
    it.opts = { ...(it.opts ?? {}), view: "row" };
    v.zones.home = home;
    localStorage.setItem("hearth.layout.v1", JSON.stringify(v));
  });
  await page.reload();
  await page.waitForSelector("text=Недавно играло");
  await page.waitForTimeout(800);
  const sec = page.locator("section", { has: page.getByRole("heading", { name: "Недавно играло" }) });
  const card = sec.locator("div.group.min-w-0.cursor-pointer").filter({ hasText: "Трек · " }).first();
  const title = await card.locator("div.truncate").first().innerText();
  await card.locator("div.truncate").first().click();
  await page.waitForTimeout(600);
  ok("title of a track → its album", await kind(), title);
  const albumUrl = await page.locator("h1").first().innerText();
  ok("nothing started", !(await player()).title, JSON.stringify(await player()));
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  await page.waitForTimeout(600);
  await card.hover();
  await card.locator("button[title='Играть']").click();
  await page.waitForTimeout(800);
  ok("▶ plays it", (await player()).title === title, JSON.stringify(await player()));
  await shot("1-home");

  await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
  await page.waitForTimeout(800);
  ok("library: «Найти в библиотеке»", (await page.getByPlaceholder("Найти в библиотеке").count()) === 1);
  ok("library: no «Фильтр»", (await page.getByText("Фильтр", { exact: true }).count()) === 0);
  await page.getByPlaceholder("Найти в библиотеке").fill("a");
  await shot("2-library");
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  await page.waitForTimeout(600);
  await card.locator("div.truncate").first().click();
  await page.waitForTimeout(800);
  console.log("album:", albumUrl);
  await page.locator("button[title^='Найти в альбоме']").click();
  await page.keyboard.type("a");
  await page.waitForTimeout(300);
  await page.locator("button", { hasText: "Сортировка" }).click();
  await shot("3-album");
  ok("album: search field opens", (await page.getByPlaceholder("Найти в альбоме").count()) === 1);
  await page.locator("button[title*='Громкость'], [title*='Громкость']").first().hover();
  console.log("player bar titles:", await page.locator("div.grid.h-\\[84px\\] button[title], div.grid.h-\\[84px\\] [title]").evaluateAll((l) => l.map((e) => e.title)));
} finally {
  await app.close();
}
