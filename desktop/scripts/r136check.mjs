// Round 136: the search on «Главная» (way back to the results, way out with the query kept), the greeting in one line with it,
// the share of finds a wave chooses by itself.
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
    const win = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => {
      const b = BrowserWindow.getAllWindows()[0];
      b.setMinimumSize(300, 300);
      b.setSize(w, h);
    }, [w, h]);
    for (const w of [1500, 1100, 900, 700]) {
      await win(w, 850);
      // a tiling compositor does not obey: the page itself is narrowed
      await page.waitForTimeout(400);
      if (Math.abs((await page.evaluate(() => innerWidth)) - w) > 20) await page.setViewportSize({ width: w, height: 850 });
      await page.waitForTimeout(500);
      const m = await page.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
        const row = document.querySelector("[data-greeting-search]");
        return { w: innerWidth, h1: r(row.querySelector("h1")), s: r(row.querySelector("[data-home-search]")), row: r(row), main: r(document.querySelector("main")), n: document.querySelectorAll("main h1").length, over: document.querySelector("main").scrollWidth - document.querySelector("main").clientWidth };
      });
      const side = m.s.l >= m.h1.r;
      const under = m.s.t >= m.h1.b;
      ok(`${m.w}: one greeting, nothing overlaps or sticks out`, m.n === 1 && (side || under) && m.over <= 0 && m.s.r <= m.main.r && m.s.r - m.s.l > 250, `${side ? "one line" : "two lines"}, search ${Math.round(m.s.r - m.s.l)} px`);
      await shot(`line-${w}`);
      await input.click();
      await input.fill("платина");
      await results.waitFor();
      await page.waitForTimeout(1200);
      const p = await page.evaluate(() => { const b = document.querySelector("[data-results]").getBoundingClientRect(); const r = document.querySelector("[data-greeting-search]").getBoundingClientRect(); return [b.width - r.width, b.top - r.bottom, innerHeight - b.bottom]; });
      ok(`${m.w}: the results are as wide as the line and end above the bottom`, Math.abs(p[0]) < 2 && p[1] > 0 && p[2] > 0, p.map(Math.round).join(" "));
      await shot(`line-${w}-open`);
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
    await page.reload();
    await page.waitForSelector("text=Недавно играло");
    await page.evaluate(() => window.__hearthFlow({ kind: "artist", name: "Bleood" }));
    await page.waitForFunction(() => window.__hearthPlayer().playing, null, { timeout: 60_000 });
    await nav("flow");
    const share = page.locator("[data-share]");
    await share.waitFor();
    await page.waitForFunction(() => document.querySelector("[data-share]")?.textContent.includes("авто"), null, { timeout: 20_000 }).catch(() => {});
    ok("a rare artist: the share is said to be chosen by the wave", (await share.innerText()).includes("авто"), `${await share.innerText()} | ${await share.getAttribute("title")}`);
    await shot("wave-rare");
    await page.evaluate(() => window.__hearthFlow(null));
    await page.waitForTimeout(6000);
    ok("the plain wave: the slider's own", !(await share.innerText()).includes("авто"), await share.innerText());
    await shot("wave-plain");
  }
} finally {
  await app.close();
}
