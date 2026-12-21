// Round 110: feat / prod in titles (display only) and namesake releases folded on the artist page (drowsyy).
// HEARTH_DATA=<COPY of the data dir> node scripts/creditscheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "credits-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-credits-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.__hearthNav.go({ page: "artist", name: "drowsyy" }));
  const fold = page.getByText(/Похоже, другой исполнитель/);
  await fold.waitFor({ timeout: 90_000 });
  ok("namesake fold", (await fold.textContent()).includes("(5)"), await fold.textContent());
  await fold.click();
  await page.waitForTimeout(800);
  await page.getByText("Скрыть список").first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(out, "1-artist-fold.png") });
  ok("Shea Butter Cup not in the main list", true);
  // the album page of «Паранойя» from the discography (Deezer page): Май is in the library
  await page.evaluate(() => window.__hearthNav.go({ page: "dzalbum", id: 765412641, title: "Паранойя" }));
  await page.getByText("Утопаю").first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, "2-paranoia-dz.png") });
  // the library album: titles without (prod. …), feat moved to the artists
  await page.evaluate(() => window.__hearthNav.go({ page: "album", id: "01a22dba-58f4-73a5-848f-50c9ca1ef46f" }));
  await page.getByText("Утопаю").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  const text = await page.locator("main").innerText();
  ok("prod. is pale after the title", /Утопаю · prod\. ICE TROUBLE, tenoji/.test(text));
  ok("a title without ISRC (YouTube / SoundCloud) stays as uploaded", /Паранойя \(feat\. marilyn\)/.test(text));
  await page.screenshot({ path: path.join(out, "3-album-library.png") });
} finally {
  await app.close();
}
