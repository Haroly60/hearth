// Выделение Ctrl / Shift + клик, меню на несколько треков, перетаскивание в «Треках», «Любимых» и плейлисте, пометка
// ускоренного сета SoundCloud. HEARTH_DATA=<copy, never the real dir> node scripts/selectcheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy");
const out = path.resolve(process.argv[2] ?? "selectcheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-select-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
const asked = [];
page.on("dialog", (d) => (asked.push(d.message()), d.accept()));
let bad = 0;
const ok = (name, v, info = "") => (console.log(v ? "ok  " : "FAIL", name, info), v || bad++);
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
const go = async (r) => (await page.evaluate((x) => window.__hearthNav.go(x), r), page.waitForTimeout(1200));
const rows = page.locator("main .track-row");
const titles = (n = 8) => rows.evaluateAll((els, k) => els.slice(0, k).map((e) => e.querySelector(".truncate").textContent), n);
const selected = () => page.locator("main .track-row[data-selected]").count();
const blank = async (i) => {
  const b = await rows.nth(i).boundingBox();
  return [b.x + b.width - 20, b.y + b.height / 2]; // the length: no link there
};
const drag = async (from, to) => {
  const [x, y] = await blank(from);
  const [, y2] = await blank(to);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + (y2 > y ? 12 : -12), { steps: 4 });
  await page.mouse.move(x, y2, { steps: 12 });
  await page.waitForTimeout(250);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

await page.waitForFunction(() => !!window.__hearthNav, null, { timeout: 90_000 });
await page.waitForTimeout(3000);
await go({ page: "library", tab: "tracks" });
const t0 = await titles();
console.log(t0);
await rows.nth(1).locator("[data-link], .truncate").first().click({ modifiers: ["Control"] }); // on the title link
await rows.nth(3).click({ modifiers: ["Control"] });
ok("ctrl", (await selected()) === 2 && (await page.locator("main input[placeholder='Фильтр']").count()) === 1);
await rows.nth(6).click({ modifiers: ["Shift"] });
ok("shift", (await selected()) === 5, String(await selected()));
await rows.nth(4).click({ modifiers: ["Control"] });
ok("ctrl again drops", (await selected()) === 4);
await rows.nth(4).click({ modifiers: ["Control"] });
await rows.nth(4).click({ button: "right", modifiers: ["Control"] });
await rows.nth(0).click({ button: "right", modifiers: ["Control"] });
ok("ctrl + right click drops, never adds, no menu", (await selected()) === 4 && !(await page.locator("text=Играть следующим").count()));
await rows.nth(3).click({ button: "right" });
await page.waitForTimeout(300);
await shot("1-menu");
await page.keyboard.press("Escape");
ok("esc closes the menu only", (await selected()) === 4);
await page.keyboard.press("Escape");
ok("esc drops the selection", (await selected()) === 0);

await drag(0, 3);
await shot("2-drag");
await page.mouse.up();
await page.waitForTimeout(1200);
ok("drag down", same((await titles()).slice(0, 4), [t0[1], t0[2], t0[3], t0[0]]), JSON.stringify((await titles()).slice(0, 4)));
ok("a drag does not play", (await page.evaluate(() => window.__hearthPlayer().playing)) !== true);
await drag(3, 0);
await page.mouse.up();
await page.waitForTimeout(1200);
ok("drag up", same(await titles(), t0));
await rows.nth(0).click({ modifiers: ["Control"] });
await rows.nth(2).click({ modifiers: ["Control"] });
await drag(0, 4);
await shot("3-group");
await page.mouse.up();
await page.waitForTimeout(1200);
const t1 = await titles();
ok("group", same(t1.slice(0, 5), [t0[1], t0[3], t0[4], t0[0], t0[2]]), JSON.stringify(t1.slice(0, 5)));
await page.keyboard.press("Escape");
await go({ page: "library", tab: "liked" });
await go({ page: "library", tab: "tracks" });
ok("kept", same(await titles(), t1));

// far: the source row leaves the DOM while the list scrolls under the pointer
const [x, y] = await blank(0);
const box = await page.locator("main").boundingBox();
await page.mouse.move(x, y);
await page.mouse.down();
await page.mouse.move(x, y + 20, { steps: 4 });
await page.mouse.move(x, box.y + box.height - 15, { steps: 10 });
await page.waitForTimeout(3000);
await shot("4-far");
await page.mouse.move(x, box.y + box.height / 2, { steps: 5 });
await page.waitForTimeout(400);
const scrolled = await page.locator("main").evaluate((m) => m.scrollTop);
await page.mouse.up();
await page.waitForTimeout(1200);
const near = await rows.evaluateAll((els) => els.map((e) => e.querySelector(".truncate").textContent));
ok("far drag", scrolled > 1500 && near.includes(t1[0]), `scrolled ${scrolled}`);
await shot("5-far-done");

// a new playlist out of a selection, then two taken out of it
await page.locator("main").evaluate((m) => (m.scrollTop = 0));
await page.waitForTimeout(500);
for (const i of [0, 1, 2, 3]) await rows.nth(i).click({ modifiers: ["Control"] });
await page.locator("[data-selection] button", { hasText: "Действия" }).click();
await page.locator("text=Добавить в плейлист").hover();
await page.waitForTimeout(300);
await shot("6-add");
const sb = await page.locator("text=+ Новый плейлист").boundingBox();
const win = await page.evaluate(() => [innerWidth, innerHeight]);
ok("submenu on screen", sb.x >= 0 && sb.x + sb.width <= win[0] && sb.y + sb.height <= win[1]);
await page.locator("text=+ Новый плейлист").click();
await page.waitForTimeout(2000);
ok("playlist of 4", (await rows.count()) === 4, String(await rows.count()));
const p0 = await titles();
await drag(0, 2);
await page.mouse.up();
await page.waitForTimeout(1000);
ok("playlist drag", same(await titles(), [p0[1], p0[2], p0[0], p0[3]]));
await rows.nth(0).click({ modifiers: ["Control"] });
await rows.nth(1).click({ modifiers: ["Control"] });
await rows.nth(1).click({ button: "right" });
await page.locator("text=Удалить из этого плейлиста").click();
await page.waitForTimeout(1200);
ok("two out of the playlist", (await rows.count()) === 2);

// delete two from the library (the copy!)
await go({ page: "library", tab: "tracks" });
const d0 = await titles();
await rows.nth(0).click({ modifiers: ["Control"] });
await rows.nth(1).click({ modifiers: ["Control"] });
await rows.nth(1).click({ button: "right" });
await page.locator("text=Удалить из библиотеки").click();
await page.waitForTimeout(2500);
ok("deleted", same((await titles()).slice(0, 4), d0.slice(2, 6)), asked.join(" | "));

await go({ page: "search" });
await page.fill("#search-input", "Big Baby Tape Dragonborn");
await page.waitForSelector("text=быстрее на", { timeout: 40_000 }).catch(() => {});
ok("sped-up set marked", (await page.locator("text=быстрее на").count()) > 0);
await page.locator("text=быстрее на").first().scrollIntoViewIfNeeded().catch(() => {});
await page.waitForTimeout(1200);
await shot("7-sets");
await go({ page: "dzalbum", id: 1243220833, sc: true });
await page.waitForSelector("text=Открыть оригинал", { timeout: 30_000 }).catch(() => {});
await shot("8-set");
await page.locator("text=Открыть оригинал").click();
await page.waitForTimeout(2500);
await shot("9-original");
await app.close();
console.log(bad ? `${bad} failed` : "all ok");
process.exit(bad ? 1 : 0);
