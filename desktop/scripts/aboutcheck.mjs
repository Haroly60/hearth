// «Об исполнителе» (owner 2026-12-22): folded = the first two lines under the photo; unfolding goes on from the same
// place (the text does not jump). HEARTH_DATA=<COPY of the data dir> node scripts/aboutcheck.mjs <out> [artist]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "about-shots");
const name = process.argv[3] ?? "Пошлая Молли";
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-about-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const ok = (n, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", n, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.evaluate((n) => window.__hearthNav.go({ page: "artist", name: n }), name);
  const btn = page.getByRole("button", { name: /^Об исполнителе/ });
  await btn.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  const first = page.locator("p[title='Развернуть описание']").first();
  const before = await first.boundingBox();
  await page.screenshot({ path: path.join(out, "1-folded.png") });
  ok("folded: two lines", before && before.height < 50, `${before?.height}`);
  await btn.click();
  await page.waitForTimeout(400);
  const after = await page.locator("p[title='Свернуть']").first().boundingBox();
  await page.screenshot({ path: path.join(out, "2-open.png") });
  ok("unfolded from the same place", after && Math.abs(after.y - before.y) < 2 && Math.abs(after.x - before.x) < 2, `${before?.x},${before?.y} → ${after?.x},${after?.y}`);
  await page.locator("p[title='Свернуть']").first().click();
  await page.waitForTimeout(300);
  ok("a click on the text folds it", (await page.locator("p[title='Развернуть описание']").count()) === 1);
  await page.locator("p[title='Развернуть описание']").first().click();
  await page.waitForTimeout(300);
  ok("a click on the folded text unfolds it", (await page.locator("p[title='Свернуть']").count()) > 0);
  // an album not in the library: everyone on a track, not only the main artist (owner 2026-12-22)
  const dz = process.env.DZ_ALBUM;
  if (dz) {
    await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id: Number(id) }), dz);
    await page.getByText("Загружаю альбом…").waitFor({ state: "detached", timeout: 60_000 });
    const t0 = Date.now();
    await page.waitForFunction(() => document.body.innerText.split("Kai Angel").length > 3, null, { timeout: 30_000 }).catch(() => {});
    console.log("     credits shown after", Date.now() - t0, "ms");
    await page.screenshot({ path: path.join(out, "3-dzalbum.png") });
    const both = await page.evaluate(() => document.body.innerText.split("9mice, Kai Angel").length - 1);
    ok("album tracks name everyone", both > 0, `${both} rows with several artists`);
  }
} finally {
  await app.close();
}
