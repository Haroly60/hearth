// Rounds 136–137: the search on «Главная» (way back to the results, way out with the query kept), the greeting in one line with it,
// the slider a wave moves by itself, and the way back.
// HEARTH_DATA=<COPY of the data dir> node scripts/r136check.mjs <out dir> [search|line|drag|wave]     (after npm run build; ~40 s each)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = process.argv[2];
const only = process.argv[3];
fs.mkdirSync(out, { recursive: true });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r136-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const nav = (p) => page.evaluate((p) => window.__hearthNav.go({ page: p }), p);
  const home = async (items) => {
    // the app writes the key itself once something was changed; `known` as of this version
    await page.evaluate((items) => {
      const k = "hearth.layout.v1";
      const s = JSON.parse(localStorage.getItem(k) ?? "null") ?? { zones: {}, known: { home: ["greeting", "search", "flow", "new-releases", "top-artists", "liked-tracks", "recent", "added-albums", "playlists", "fav-albums", "fav-artists", "#pairs"] } };
      s.zones.home = items;
      localStorage.setItem(k, JSON.stringify(s));
      localStorage.setItem("hearth.look.active", "x");
    }, items);
    await page.reload();
    await page.waitForSelector("text=Недавно играло");
    await page.waitForTimeout(800);
  };
  const LINE = [{ id: "greeting" }, { id: "search", beside: true }, { id: "flow" }, { id: "recent" }];
  const results = page.locator("[data-results]");
  const input = page.locator("#search-input");
  const text = () => input.inputValue();
  const type = async (q) => {
    await page.keyboard.press("Control+k");
    await page.keyboard.type(q, { delay: 30 });
    await results.waitFor();
    await page.waitForTimeout(3000);
  };

  if (!only || only === "search") {
    await home([{ id: "greeting" }, { id: "search" }, { id: "flow" }, { id: "recent" }]);
    await type("платина");
    await results.locator("button:has-text('Показать ещё')").first().click();
    const album = results.locator("h3:has-text('Альбомы') + div img").first(); // below 50 opened rows
    await album.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    const top = await results.evaluate((el) => el.scrollTop);
    await shot("search-open");
    // an album from the results and back
    await album.click();
    await page.waitForFunction(() => !document.querySelector("[data-home-search]"));
    await page.waitForTimeout(1200);
    await page.locator("button[title^='Назад']").first().click();
    await results.waitFor();
    await page.waitForTimeout(1500);
    const back = await results.evaluate((el) => el.scrollTop);
    ok("back: the same results, scrolled as before", (await text()) === "платина" && top > 0 && Math.abs(back - top) < 4, `${top} → ${back}`);
    await shot("search-back");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    ok("Esc: folded, the query stays, the field lets go", !(await results.count()) && (await text()) === "платина" && (await page.evaluate(() => document.activeElement?.id !== "search-input")));
    await input.click();
    ok("a click on the field: open again", await results.isVisible());
    await page.locator("[data-home-search] button[title^='Свернуть']").click();
    ok("the arrow: folded, the query stays", !(await results.count()) && (await text()) === "платина");
    await page.keyboard.press("Control+k");
    await page.keyboard.type("lx", { delay: 5 });
    ok("Ctrl+K and typing: a new query", (await text()) === "lx", await text());
    await page.waitForTimeout(500);
    await page.locator("nav button:has-text('Главная'), nav button[title='Главная']").first().click();
    await page.waitForTimeout(200);
    ok("«Главная» while open: folded", !(await results.count()) && (await text()) === "lx");
    await nav("library");
    await page.waitForTimeout(300);
    await nav("home");
    await page.waitForTimeout(300);
    ok("folded before leaving: come to again, still folded, with the query", !(await results.count()) && (await text()) === "lx");
    await input.click();
    await results.locator("button:has-text('Открыть на всю страницу')").click();
    await page.waitForTimeout(400);
    ok("the whole page: the same query", (await text()) === "lx");
  }

  if (!only || only === "line") {
    await home(LINE);
    const size = async (w) => {
      await app.evaluate(({ BrowserWindow }, w) => {
        const b = BrowserWindow.getAllWindows()[0];
        b.setMinimumSize(300, 300);
        b.setSize(w, 850);
      }, w);
      await page.waitForTimeout(400);
      // a tiling compositor does not obey: the page itself is narrowed
      if (Math.abs((await page.evaluate(() => innerWidth)) - w) > 20) await page.setViewportSize({ width: w, height: 850 });
      await page.waitForTimeout(500);
    };
    for (const w of [1500, 1100, 850, 700]) {
      await size(w);
      const m = await page.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
        const h = [...document.querySelectorAll("main h1")].filter((x) => x.offsetParent);
        const main = document.querySelector("main");
        return { h: h.map(r), input: r(document.querySelector("#search-input")), field: r(document.querySelector("#search-input").parentElement), flow: r(document.querySelector("[data-flow-card]")), over: main.scrollWidth - main.clientWidth };
      });
      const one = m.h.length === 1 && m.h[0].r <= m.field.l && Math.abs((m.h[0].t + m.h[0].b - m.field.t - m.field.b) / 2) < 2;
      const under = m.h.length === 1 && m.h[0].b <= m.field.t;
      ok(`${w}: one greeting, beside the field on one middle line, or above it`, (one || under) && m.over <= 0 && m.input.r - m.input.l > 150, `${one ? "beside" : "above"}, input ${Math.round(m.input.r - m.input.l)} px`);
      ok(`${w}: the edges are those of the block under it`, Math.abs(m.h[0].l - m.flow.l) < 2 && Math.abs(m.field.r - m.flow.r) < 2, `${m.field.l}/${m.flow.l} ${m.field.r}/${m.flow.r}`);
      await shot(`line-${w}`);
      await input.click();
      await input.fill("платина");
      await results.waitFor();
      await page.waitForTimeout(700);
      const x = () => page.locator("button[title='Очистить']").evaluate((e) => Math.round(e.getBoundingClientRect().left * 10) / 10);
      const open = await x();
      await shot(`line-${w}-open`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      ok(`${w}: ✕ stays where it is when the results close`, (await x()) === open, `${open}`);
      await page.locator("button[title='Очистить']").click();
      await page.keyboard.press("Escape");
    }
  }

  if (!only || only === "drag") {
    await home([{ id: "greeting" }, { id: "search" }, { id: "flow" }, { id: "recent" }]);
    ok("apart by default", !(await page.locator("[data-greeting-search]").count()));
    await nav("settings");
    await page.locator("main button:has-text('Расположение')").first().click();
    const cell = (id) => page.locator(`[data-zone=home] [data-cell=${id}], [data-cell=${id}]`).first();
    if (!(await cell("greeting").count())) await page.locator("main button:has-text('Главная')").first().click();
    await cell("search").scrollIntoViewIfNeeded();
    const a = await cell("search").boundingBox();
    const b = await cell("greeting").boundingBox();
    const grip = await cell("search").locator("button, [aria-roledescription]").first().boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 60, a.y - 5, { steps: 5 });
    await page.mouse.move(b.x + b.width * 0.7, b.y + b.height / 2, { steps: 8 });
    await page.waitForTimeout(300);
    await shot("drag");
    await page.mouse.up();
    await page.waitForTimeout(300);
    await shot("dragged");
    await nav("home");
    await page.waitForTimeout(400);
    ok("the search dropped on the greeting: one line", (await page.locator("[data-greeting-search] h1").count()) === 1 && (await page.locator("[data-greeting-search] #search-input").count()) === 1);
  }

  if (!only || only === "wave") {
    await page.evaluate(() => localStorage.setItem("hearth.flow", JSON.stringify({ novelty: 0.1 })));
    // the queue in Core has its own memory by now
    await page.evaluate(() => globalThis.__hearthMirror?.call("flow.setNovelty", [0.1]));
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForSelector("text=Недавно играло");
    await nav("flow");
    const slider = page.locator("main input[aria-label='Доля нового']");
    const share = page.locator("[data-share]");
    await share.waitFor();
    const at = () => slider.inputValue().then(Number);
    const start = (seed) => page.evaluate((s) => window.__hearthFlow(s), seed);
    ok("before: the user's own", (await at()) === 0.1);
    await start({ kind: "artist", name: "Bleood" });
    await page.waitForFunction(() => window.__hearthPlayer().playing, null, { timeout: 60_000 });
    await page.waitForFunction(() => Number(document.querySelector("main input[aria-label='Доля нового']").value) > 0.1, null, { timeout: 10_000 });
    await page.waitForTimeout(300);
    ok("it travels, in sight", (await page.locator(".hslider-glide").count()) > 0);
    await page.waitForTimeout(500);
    ok("a rare artist: the slider has moved, no note over the player", (await at()) >= 0.2 && !(await page.locator("[data-toast]:has-text('ползунок')").count()), `${await at()} | ${await share.innerText()}`);
    ok("the line about the wave says why", await page.locator("text=Похожего мало").first().isVisible());
    await shot("wave-moved");
    await nav("home");
    await page.waitForTimeout(500);
    await shot("wave-moved-home");
    ok("«Главная»: ↺ beside the slider", (await page.locator("[data-flow-card] [data-slide-back]").count()) === 1);
    await page.waitForTimeout(7000);
    ok("the words are gone, ↺ stays", !(await page.locator("text=Похожего мало").count()) && (await page.locator("[data-slide-back]").count()) === 1);
    await nav("flow");
    await page.locator("[data-slide-back]").click();
    const inCore = await page.evaluate(() => !!globalThis.__hearthMirror); // then it is Core that asks, there is nothing to see here
    const req = inCore ? { held: true, novelty: 0.1 } : (await page.waitForResponse((r) => r.url().endsWith("/flow/next"))).request().postDataJSON();
    await page.waitForTimeout(300);
    ok("put back: asked for as the user has it", (await at()) === 0.1 && req.held === true && req.novelty === 0.1, JSON.stringify([req.held, req.novelty]));
    await slider.focus();
    await page.keyboard.press("Home");
    const j0 = inCore ? { tracks: [{ preview: false, artists: ["?"] }] } : await (await page.waitForResponse((r) => r.url().endsWith("/flow/next"))).json();
    await page.waitForTimeout(1500);
    ok("0 % by hand: only the library, and the slider stays", (await at()) === 0 && j0.tracks.length > 0 && j0.tracks.every((t) => !t.preview), `${j0.tracks.map((t) => t.artists[0]).join(", ")}`);
    await shot("wave-held");
    await start({ kind: "artist", name: "Bleood" });
    await page.waitForFunction(() => Number(document.querySelector("main input[aria-label='Доля нового']").value) > 0.1, null, { timeout: 15_000 });
    await page.waitForTimeout(1500);
    await page.locator("[data-share] [data-slide-back]").click();
    await page.waitForTimeout(300);
    ok("↺ by the share: back too", (await at()) === 0);
    await start(null);
    await page.waitForTimeout(4000);
    ok("the plain wave: the user's own", (await at()) === 0 && !(await page.locator("[data-share] [data-slide-back]").count()));
  }
} finally {
  await app.close();
}
