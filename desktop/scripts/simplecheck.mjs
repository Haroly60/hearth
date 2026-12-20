// «Упрощённый» on a new install, «Базовый» and own interfaces, the queue («В конец очереди» for waves and releases),
// the EP label, YouTube snippets. HEARTH_DATA=<COPY of the data dir> node scripts/simplecheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "simple-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
fs.rmSync(path.join(process.env.HEARTH_DATA, "ui-state.json"), { force: true }); // a new install
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-simple-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
const step = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    ok(name, false, e.message.split("\n").slice(0, 4).join(" | "));
    await page.screenshot({ path: path.join(out, `fail-${name}.png`) });
    await page.keyboard.press("Escape");
  }
};
const page = await app.firstWindow();
page.setDefaultTimeout(15_000);
page.on("pageerror", (e) => ok("no page errors", false, e.message));
await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
const menu = page.locator("div.fixed.z-50.min-w-56");
const item = (t) => menu.locator("button", { hasText: t });
const player = () => page.evaluate(() => window.__hearthPlayer());
const go = async (r) => {
  await page.evaluate((x) => window.__hearthNav.go(x), r);
  await page.waitForTimeout(900);
};
const until = async (fn, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(200)) if (await fn()) return true;
  return false;
};
const FAR = process.argv[3] ?? "Massive Attack"; // not in the library
const active = () => page.evaluate(() => localStorage.getItem("hearth.look.active"));
try {
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const core = await page.evaluate(() => window.hearth.coreUrl);
  const get = (p) => page.evaluate((u) => fetch(u).then((r) => r.json()), core + p);
  await page.waitForTimeout(2500);
  await step("simple-home", async () => {
    ok("new install: «Упрощённый»", (await active()) === "simple");
    console.log("sidebar:", JSON.stringify(await page.locator("nav button").allInnerTexts()));
    await shot("1-home-simple");
  });
  const tracks = await get("/library/tracks");
  const count = Map.groupBy(tracks, (t) => t.artists[0]);
  const [artist] = [...count].sort((a, b) => b[1].length - a[1].length)[0];
  await step("artist-wave", async () => {
    await go({ page: "artist", name: artist });
    await shot("2-artist-simple");
    await page.locator("[title^='Ещё: играть следующим']").first().click();
    console.log("artist menu:", JSON.stringify(await menu.locator(":scope > button, :scope > div > button").allInnerTexts()));
    await item("Играть сейчас").click();
    await until(async () => (await player()).queue > 0);
    await page.locator("h1").first().click({ button: "right" });
    await item("Волна по исполнителю").hover();
    await page.waitForTimeout(200);
    await shot("3-artist-menu");
    await item("В конец очереди").last().click();
    const q = JSON.parse(await page.evaluate(() => localStorage.getItem("hearth.upnext") ?? "[]"));
    ok("wave is after the queue", q.length === 1 && q[0].kind === "wave", JSON.stringify(q));
    if (!(await page.locator("[data-upnext]").count())) await page.locator("button[title*='чередь']").last().click();
    await page.waitForSelector("[data-upnext]");
    await page.locator("[data-upnext]").scrollIntoViewIfNeeded();
    await shot("4-queue");
    // now: the menu's own line
    await page.locator("h1").first().click({ button: "right" });
    await item(`Только ${artist}`).click();
    ok("«Только X» starts", await until(async () => (await player()).ctx?.id?.endsWith(":only")), JSON.stringify((await player()).ctx));
  });
  await step("far-artist", async () => {
    await go({ page: "artist", name: FAR });
    const t0 = Date.now();
    await page.locator("h1").first().click({ button: "right" });
    await item("Волна по исполнителю").click();
    await page.waitForTimeout(1500);
    await shot("5-far-artist");
    const good = await until(async () => (await player()).ctx?.id === "artist:" + FAR, 95_000);
    const cur = await player();
    ok("a wave by an artist who is not in the library", good, `${Math.round((Date.now() - t0) / 1000)} s, ${cur.title}`);
  });
  await step("release", async () => {
    await go({ page: "home" });
    const card = page.locator("[data-dz-card], .group.min-w-0.cursor-pointer").last();
    await card.scrollIntoViewIfNeeded();
    await card.click({ button: "right" });
    await page.waitForTimeout(200);
    await shot("6-release-menu");
    console.log("card menu:", JSON.stringify(await menu.locator("button").allInnerTexts()));
    await page.keyboard.press("Escape");
  });
  await step("ep", async () => {
    const a = (await get("/library/albums")).find((x) => /00 Pools/i.test(x.title));
    await go({ page: "album", id: a.id });
    await page.waitForTimeout(2500);
    const head = await page.locator("main, body").first().innerText();
    ok("00 Pools is an EP", /(^|\n)EP(\n|$)/i.test(head) && !/(^|\n)сингл(\n|$)/i.test(head));
    await shot("7-ep");
  });
  await step("youtube", async () => {
    await go({ page: "search" });
    await page.locator("input").first().fill("funeral — $250 open (Snippet 06.09.2026)");
    ok("the snippet is found by itself", await until(async () => (await page.locator("[data-yt]", { hasText: "$250 open" }).count()) > 0, 20_000));
    await page.waitForTimeout(800);
    await shot("8-snippet");
    await go({ page: "ytchannel", id: "UCpx9ARPRS4fNFlou4lV_Qrg", name: "Eclypse_me" });
    await page.getByText("Сниппеты и отрывки").waitFor();
    await page.getByPlaceholder("Найти на канале").fill("funeral");
    ok("the channel's search", await until(async () => (await page.locator("[data-yt-found]").innerText().catch(() => "")).toLowerCase().includes("funeral"), 15_000));
    await shot("9-channel");
  });
  await step("looks", async () => {
    await go({ page: "settings" });
    await shot("10-settings-simple");
    await page.locator("[data-looks] [role=radio]", { hasText: "Базовый" }).click();
    ok("«Базовый» is on", (await active()) === "base");
    await go({ page: "home" });
    await shot("11-home-base");
    await go({ page: "settings" });
    await page.locator("[data-looks] > div:last-child button").click();
    await page.waitForTimeout(900);
    const looks = JSON.parse(await page.evaluate(() => localStorage.getItem("hearth.looks.v1") ?? "[]"));
    ok("a change makes an own interface", looks.length === 1 && (await active()) === looks[0]?.id, looks.map((l) => l.name).join());
    await shot("12-settings-own");
    await page.reload();
    await page.waitForSelector("nav button");
    ok("it is still on after a restart", (await active()) === looks[0]?.id);
  });
} finally {
  await app.close();
}
