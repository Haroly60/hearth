// Rounds 111–112: «Об исполнителе» from Genius in the header (folded, unfolds), the header picture (blurred) with
// and without the description, the photo from Genius, the namesakes as one word in the discography heading. HEARTH_DATA=<COPY of the data dir> node scripts/aboutcheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "about-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-about-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  page.on("console", (m) => /Content Security Policy/.test(m.text()) && ok("no CSP refusals", false, m.text().slice(0, 160)));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.waitForTimeout(1500);
  // the header picture, blurred (Настройки → Расположение → Страница исполнителя → «Об исполнителе»)
  await page.evaluate(() => {
    const l = JSON.parse(localStorage.getItem("hearth.layout.v1") ?? '{"zones":{},"known":{}}');
    l.zones = l.zones ?? {};
    l.zones.artist = [{ id: "about", opts: { bg: "blur" } }, { id: "tracks" }, { id: "albums" }, { id: "discography" }];
    localStorage.setItem("hearth.layout.v1", JSON.stringify(l));
    localStorage.setItem("hearth.look.active", "x");
  });
  await page.reload();
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.evaluate(() => window.__hearthNav.go({ page: "artist", name: "drowsyy" }));
  const about = page.getByRole("button", { name: /Об исполнителе/ });
  await about.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500);
  await page.evaluate(() => document.querySelector("main").scrollTo(0, 0));
  await page.screenshot({ path: path.join(out, "1-folded-blur.png") });
  const h = await about.evaluate((e) => e.getBoundingClientRect().height);
  ok("folded = one line", h < 30, `${h}px`);
  ok("in the header", (await about.evaluate((e) => !!e.closest(".isolate"))));
  await about.click();
  await page.waitForTimeout(500);
  ok("unfolds to the description", (await page.getByText(/Новосибирске/).count()) > 0);
  await page.screenshot({ path: path.join(out, "2-open.png") });
  const fold = page.getByRole("button", { name: /^тёзка\? 5$/ });
  await fold.scrollIntoViewIfNeeded();
  ok("namesakes: one word in the heading", (await fold.count()) === 1);
  await page.screenshot({ path: path.join(out, "3-heading.png") });
  // the picture stays, the description goes
  await page.evaluate(() => {
    const l = JSON.parse(localStorage.getItem("hearth.layout.v1"));
    l.zones.artist[0].opts = { bg: "sharp", bio: false };
    localStorage.setItem("hearth.layout.v1", JSON.stringify(l));
  });
  await page.reload();
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.evaluate(() => window.__hearthNav.go({ page: "artist", name: "drowsyy" }));
  await page.waitForTimeout(4000);
  await page.evaluate(() => document.querySelector("main").scrollTo(0, 0));
  ok("no description when off", (await page.getByRole("button", { name: /Об исполнителе/ }).count()) === 0);
  ok("the picture stays", (await page.locator("img[src*='images.genius.com']").count()) >= 1);
  await page.screenshot({ path: path.join(out, "4-bg-only.png") });
} finally {
  await app.close();
}
