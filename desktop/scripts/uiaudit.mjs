// UI walk for a usability review: every page, tab, menu and dialog a user meets, scrolled screens of long pages.
// Usage: HEARTH_DATA=<copy of the data dir> node scripts/uiaudit.mjs <outDir> [build=1]
// The copy: other port/sync_port, friends off, no sync peers (it plays and searches for real).
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = path.resolve(process.argv[2] ?? "uiaudit");
fs.mkdirSync(out, { recursive: true });
if (process.argv[3] !== "0") execSync("npx vite build --logLevel warn && node scripts/build-main.mjs", { stdio: "inherit" });

const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "hearth-audit-"));
const app = await electron.launch({
  executablePath: electronBin,
  args: [`--user-data-dir=${profile}`, "--mute-audio", "."],
  env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" },
});
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("nav", { timeout: 90_000 });
await page.waitForTimeout(3000);
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(0.8));

let n = 0;
async function shot(name) {
  await page.waitForTimeout(700);
  const { width, height } = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds());
  const file = `${String(++n).padStart(2, "0")}-${name}.png`;
  await page.screenshot({ path: path.join(out, file), clip: { x: 0, y: 0, width, height } });
  console.log("shot", file);
}
/** long pages: one shot per screen of <main> */
async function scrolled(name, max = 6) {
  for (let i = 0; i < max; i++) {
    const more = await page.evaluate((i) => {
      const els = [...document.querySelectorAll("main, main *")].filter((e) => e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY !== "visible");
      const el = els.sort((a, b) => b.clientHeight - a.clientHeight)[0];
      if (!el) return i === 0;
      el.scrollTop = i * el.clientHeight * 0.9;
      return el.scrollTop + el.clientHeight < el.scrollHeight || i === 0;
    }, i);
    await shot(`${name}-${i + 1}`);
    if (!more) break;
  }
}
const nav = async (label) => {
  await page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
  await page.waitForTimeout(600);
};
const click = async (sel, text) => {
  const l = text ? page.locator(sel, { hasText: text }).first() : page.locator(sel).first();
  await l.click({ timeout: 3000 }).catch((e) => console.log("no", sel, text ?? "", e.message.split("\n")[0]));
  await page.waitForTimeout(500);
};

await scrolled("home", 3);
await nav("Поиск");
await shot("search-empty");
for (const q of ["drowsyy люби меня алина", "17 SEVENTEEN USB"]) {
  await page.locator("#search-input").fill(q);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(9000);
  await scrolled(`search-${q.split(" ")[0]}`, 3);
}
await nav("Поток");
await page.waitForTimeout(1500);
await shot("flow");
await click("main button[title]", "");
for (const tab of ["Все треки", "Альбомы", "Исполнители", "Плейлисты", "Любимые треки"]) {
  await nav("Библиотека");
  await click("main button", tab);
  await shot(`library-${tab}`);
}
await click("main button", "Все треки");
// a track row: menu
await page.locator(".track-row").nth(1).click({ button: "right" }).catch(() => {});
await shot("track-menu");
const wrong = page.locator("text=Не та версия").first();
if (await wrong.count()) {
  await wrong.click();
  await shot("complaint");
  await page.keyboard.press("Escape");
} else await page.keyboard.press("Escape");
await page.locator(".track-row").nth(2).dblclick({ position: { x: 60, y: 18 } }).catch(() => {});
await page.waitForTimeout(2500);
await shot("playing");
await page.locator("footer").first().hover().catch(() => {});
await shot("player-hover");
await click("main button", "Альбомы");
await click("main .group.cursor-pointer");
await scrolled("album", 2);
await click("main .track-row button.hover\\:underline");
await scrolled("artist", 3);
await nav("Друзья");
await scrolled("friends", 2);
await nav("Статистика");
await scrolled("stats", 4);
await nav("Проверить");
await scrolled("review", 4);
await nav("Настройки");
await scrolled("settings", 12);
await page.keyboard.press("v");
await shot("now-playing");
await page.keyboard.press("Escape");
await page.keyboard.press("Space");
await app.close();
console.log("saved to", out);
