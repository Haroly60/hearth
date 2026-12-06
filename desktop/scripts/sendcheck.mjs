// «Отправить другу» both ways between this window and a second test Core (files → window's library and back).
// HEARTH_DATA=<copy with tracks> FRIEND=<http address of a second test Core with tracks, exchange on> node scripts/sendcheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA || !process.env.FRIEND) throw new Error("set HEARTH_DATA and FRIEND");
const out = path.resolve(process.argv[2] ?? "sendcheck");
fs.mkdirSync(out, { recursive: true });
const F = async (m, p, body) => {
  const r = await fetch(process.env.FRIEND + p, { method: m, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`);
  return r.json();
};
const until = async (fn, ms = 60_000) => {
  for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 400))) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error("timeout");
};
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-send-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
await page.waitForFunction(() => !!window.__hearthNav, null, { timeout: 90_000 });
await page.waitForTimeout(2000);
await page.evaluate(() => window.__hearthNav.go({ page: "settings" }));
const sec = page.locator("section", { has: page.locator("h2:text-is('Обмен с друзьями')") });
await sec.scrollIntoViewIfNeeded();
if (!(await sec.locator("text=Показать код").count())) await sec.locator("button.relative").first().click();
await sec.locator("button", { hasText: "Показать код" }).click();
const code = (await sec.locator(".text-4xl").innerText()).trim();
const port = (await sec.locator(".bg-surface-2 .font-mono.select-all").last().innerText()).split(":").pop();
const joined = F("POST", "/peers/friends/pair", { url: `127.0.0.1:${port}`, code });
await page.locator("[role=dialog] button:text-is('Добавить')").click({ timeout: 20_000 });
await joined;
await page.waitForSelector("text=в сети · взято", { timeout: 20_000 });

// window → friend: two selected tracks
const had = (await F("GET", "/library/tracks")).length;
await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
await page.waitForTimeout(1200);
const rows = page.locator("main .track-row");
await rows.nth(0).click({ modifiers: ["Control"] });
await rows.nth(1).click({ modifiers: ["Control"] });
await rows.nth(1).click({ button: "right" });
await page.locator("text=Отправить другу").hover();
await page.waitForTimeout(300);
await shot("1-menu");
await page.locator("text=Отправить другу").locator("xpath=..").locator("button").nth(1).click();
await page.waitForSelector("text=ждём согласия", { timeout: 20_000 });
await shot("2-sent");
const [o] = await F("GET", "/peers/offers");
console.log("offered:", o.total, o.tracks.map((t) => t.title).join(" | "));
await F("POST", `/peers/offers/${o.id}`, { ok: true });
await until(async () => (await F("GET", "/peers/offers"))[0]?.status === "done");
const got = await F("GET", "/library/tracks");
console.log("friend's library:", had, "→", got.length, "covers:", got.filter((t) => t.cover).length);

// friend → window
const own = got.find((t) => !o.tracks.some((x) => x.title === t.title));
const me = (await F("GET", "/peers/friends")).friends[0];
await until(async () => (await F("GET", "/peers/friends")).friends[0].online);
await F("POST", `/peers/friends/${me.device_id}/send`, { track_ids: [own.id] });
await page.waitForSelector("text=тебе прислали трек", { timeout: 20_000 });
await page.waitForTimeout(400);
await shot("3-ask");
await page.locator("[role=dialog] button:text-is('Добавить')").click();
await page.waitForSelector("text=в библиотеке: 1 трек", { timeout: 60_000 });
await page.waitForTimeout(1200);
await shot("4-done");
console.log("in the window:", (await rows.first().innerText()).replace(/\n/g, " "), "| expected:", own.title);
await app.close();
