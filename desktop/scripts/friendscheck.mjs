// Обмен с друзьями + окно «Подключить?»: settings off / on, the code card, the request dialog, a friend in the list.
// HEARTH_DATA=<copy, never the real dir> FRIEND=<http address of a second test Core> node scripts/friendscheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA || !process.env.FRIEND) throw new Error("set HEARTH_DATA and FRIEND");
const out = path.resolve(process.argv[2] ?? "friendscheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-friends-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const shot = async (n) => {
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n);
};
await page.waitForFunction(() => !!window.__hearthNav, null, { timeout: 90_000 });
await page.waitForTimeout(3000);
await page.evaluate(() => window.__hearthNav.go({ page: "settings" }));
const sec = page.locator("section", { has: page.locator("h2:text-is('Обмен с друзьями')") });
await sec.scrollIntoViewIfNeeded();
await shot("off");
await sec.locator("button.relative").first().click();
await sec.locator("text=Показать код").click();
const code = (await sec.locator(".text-4xl").innerText()).trim();
const port = (await sec.locator(".font-mono").first().innerText()).split(":").pop();
await sec.scrollIntoViewIfNeeded();
await shot("code");
const joined = fetch(`${process.env.FRIEND}/peers/friends/pair`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ url: `127.0.0.1:${port}`, code }),
});
await page.waitForSelector("text=Добавить друга?", { timeout: 15_000 });
await shot("ask");
await page.locator("[role=dialog] button:text-is('Добавить')").click();
console.log("joined:", (await joined).status);
await page.waitForSelector("text=в сети · взято", { timeout: 15_000 });
await sec.scrollIntoViewIfNeeded();
await shot("friend");
const sync = page.locator("section", { has: page.locator("h2:text-is('Синхронизация')") });
await sync.scrollIntoViewIfNeeded();
await shot("sync");
await app.close();
