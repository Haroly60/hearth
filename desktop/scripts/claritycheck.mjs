// «Поиск» (library / web / «Добавления») and «Друзья» (one invitation both ways).
// HEARTH_DATA=<test data with «Big Baby Tape»> FRIEND=<http address of a second test Core, exchange on> node scripts/claritycheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA || !process.env.FRIEND) throw new Error("set HEARTH_DATA and FRIEND");
const out = path.resolve(process.argv[2] ?? "claritycheck");
fs.mkdirSync(out, { recursive: true });
const F = async (m, p, body) => {
  const r = await fetch(process.env.FRIEND + p, { method: m, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`);
  return r.json();
};
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-clarity-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
const go = (r) => page.evaluate((x) => window.__hearthNav.go(x), r);
await page.waitForFunction(() => !!window.__hearthNav, null, { timeout: 90_000 });
await page.waitForTimeout(2000);

await go({ page: "search" });
await shot("1-empty");
await page.fill("#search-input", "big baby tape");
const songs = page.locator("[data-song]");
await songs.first().waitFor({ timeout: 30_000 });
await page.waitForTimeout(2500);
await shot("2-results");
await page.fill("#search-input", "daft punk one more time");
await songs.filter({ hasText: "One More Time" }).first().waitFor({ timeout: 30_000 });
await page.waitForTimeout(1500);
const row = songs.filter({ hasText: "One More Time" }).first();
await row.locator("button", { hasText: "Добавить" }).click();
await page.waitForTimeout(2500);
await shot("3-adding");
await songs.nth(1).locator("button").first().click(); // listen to another one meanwhile
await page.waitForTimeout(1500);
await shot("4-listening");
await row.locator("text=в библиотеке").waitFor({ timeout: 180_000 });
await shot("5-added");
console.log("row:", (await row.innerText()).replace(/\n/g, " | "));
console.log("player:", await page.evaluate(() => document.querySelector("footer")?.innerText.slice(0, 120)));
await page.locator("button", { hasText: "Добавления" }).click();
await page.waitForTimeout(500);
await shot("6-adds");
await page.locator("#search-input").fill("https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV");
await page.waitForTimeout(1000);
await shot("7-link");

await go({ page: "friends" });
await page.waitForTimeout(500);
await shot("8-friends-off");
await page.locator("button", { hasText: "Включить обмен" }).click();
await page.locator("button", { hasText: "Создать приглашение" }).click();
await page.locator("[data-invite]").waitFor();
await page.locator("button", { hasText: "Скопировать" }).click();
await page.locator("button", { hasText: "Скопировано" }).waitFor({ timeout: 5000 });
await shot("9-invite");
const text = await app.evaluate(({ clipboard }) => clipboard.readText());
console.log("clipboard:", text.replace(/[0-9a-z.-]+:\d+/gi, "<address>"));
// the friend invites, the window pastes
const c = await F("POST", "/peers/code", { kind: "friend" });
const area = page.locator("textarea");
await area.fill("привет");
await page.waitForTimeout(300);
await shot("10-not-invite");
await area.fill(`Приглашение в Hearth: ${c.code} ${c.addresses.join(" ")}`);
await page.locator("button", { hasText: "Подключиться" }).click();
let q = [];
for (let i = 0; i < 60 && !q.length; i++, await page.waitForTimeout(300)) q = await F("GET", "/peers/requests");
await shot("11-waiting");
await F("POST", `/peers/requests/${q[0].id}`, { ok: true });
await page.locator("text=получено 0").waitFor({ timeout: 20_000 });
await page.waitForTimeout(6000);
await shot("12-friend");
await app.close();
