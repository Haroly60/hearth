// Round 44: seeking a track turned on from the search (library / web / snippet), the wave button and the way back,
// animations with the system's «no animations», the waves and the fog of «Поток».
// Usage: HEARTH_DATA=<COPY of the data dir> node scripts/round44check.mjs <outDir>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r44-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(60_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  const bar = page.locator("div.h-\\[84px\\]");
  const eng = () => page.evaluate(() => ({ id: window.__hearthEngine.currentId(), pos: window.__hearthEngine.position(), dur: window.__hearthEngine.duration() }));
  const seekTo = async (share) => {
    const b = await bar.locator(".hslider").first().boundingBox();
    await page.mouse.click(b.x + b.width * share, b.y + b.height / 2);
    await wait(400);
  };
  const times = async () => (await bar.locator("span.w-10").allInnerTexts()).join(" / ");
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await wait(2500);

  await nav("Поиск");
  await page.fill("#search-input", "99 problems big baby tape");
  await page.waitForSelector("text=В интернете");
  await wait(3000);
  await shot("01-search");
  // a web result heard in full
  const listen = page.locator('main button[title^="Слушать"]');
  console.log("listen buttons:", await listen.count(), await listen.evaluateAll((b) => b.map((x) => x.title).slice(0, 6)));
  await page.locator("[data-song] button[title^='Слушать']").first().click();
  await page.waitForFunction(() => window.__hearthEngine.currentId() !== null, null, { timeout: 90_000 });
  await wait(1500);
  await seekTo(0.5);
  console.log("web track seek 50 %:", JSON.stringify(await eng()), await times());
  const st = async () => `${(await eng()).id?.slice(-4)} @${Math.round((await eng()).pos)} s | ${(await bar.innerText()).split("\n").slice(0, 2).join(" / ")}`;
  const toast = () => page.locator(".bottom-24").innerText({ timeout: 8000 }).then((x) => x.replace(/\n/g, " | "), () => "—");
  console.log("before the wave:", await st());
  const wave = bar.locator('button[title^="Волна по этому"], button[title^="Дальше волна"]');
  await wave.click();
  console.log("wave button:", await toast(), "→", await st());
  await shot("02-wave-toast");
  await wave.click();
  await wait(700);
  console.log("pressed again:", await toast(), "→", await st());
  await nav("Поток");
  await page.waitForSelector("[data-waves]");
  await wait(4000);
  await shot("03-flow");
  await page.locator("[data-waves] button:has-text('Случайный трек')").click();
  console.log("random:", await toast());
  await wait(2500);
  console.log("random plays:", await st());
  await shot("04-flow-random");
  await bar.locator('button[title^="Назад"]').click();
  await wait(1500);
  console.log("⏮ →", await st());
  for (const w of ["Давно не слушал", "Новинки", "Под меня"]) {
    await page.locator(`[data-waves] button:has-text('${w}')`).click();
    await wait(3500);
    console.log(`${w}:`, await toast(), "→", await st());
  }
  await page.locator("button:has-text('Подробности')").click();
  await wait(500);
  await shot("05-flow-details");
  await page.locator("label:has-text('Туман внутри шара') input").click();
  await wait(700);
  await shot("06-flow-no-fog");
  await page.locator("label:has-text('Туман внутри шара') input").click();
  const ms = await page.evaluate(() => new Promise((r) => { let n = 0; const f = () => { n++; requestAnimationFrame(f); }; f(); setTimeout(() => r(n / 2), 2000); }));
  console.log("fps on «Поток»:", ms);
  // the system asks for no animations
  await page.emulateMedia({ reducedMotion: "reduce" });
  await nav("Главная");
  await nav("Поток");
  await wait(1500);
  const pic = () => page.evaluate(() => { const c = document.querySelector("main canvas + div, main canvas")?.ownerDocument.querySelectorAll("main canvas"); return [...c].at(-1).toDataURL().length + ":" + [...c].at(-1).toDataURL().slice(3000, 3200); });
  const moves = async () => { const a = await pic(); await wait(1200); return a !== (await pic()); };
  console.log("system «no animations»: moves =", await moves(), "| toast:", await toast());
  await shot("07-still");
  await page.locator(".bottom-24 button:has-text('Включить')").click();
  await wait(1200);
  console.log("«Включить в Hearth»: moves =", await moves());
  await nav("Настройки");
  await page.locator("[data-program-check] button").first().click();
  await page.waitForSelector("text=Видеокарта");
  await page.locator("[data-program-check]").scrollIntoViewIfNeeded();
  await wait(300);
  console.log("check:", (await page.locator("[data-program-check]").innerText()).replace(/\n/g, " | "));
  await shot("08-check");
  // a 30 s snippet (album page): the bar belongs to it
  const before = await st();
  await page.evaluate(() => document.activeElement?.blur());
  await nav("Поиск");
  await page.fill("#search-input", "big baby tape bandana");
  await page.waitForSelector("[data-song] [title^='Открыть альбом']");
  await page.locator("[data-song] [title^='Открыть альбом']").first().click();
  const snip = page.locator('main button:has-text("отрывок")');
  await snip.first().waitFor({ state: "attached", timeout: 30_000 }).catch(() => {});
  console.log("snippet buttons:", await snip.count());
  if (await snip.count()) {
    await snip.first().locator("xpath=ancestor::*[contains(concat(' ', @class, ' '), ' group ')][1]").hover();
    await page.locator('main button:has-text("отрывок"):visible').first().click();
    await wait(2500);
    await seekTo(0.6);
    console.log("snippet, seek 60 %:", await times(), "| player before:", before, "| now:", await st());
  }
  await shot("09-snippet");
} finally {
  await app.close();
}
