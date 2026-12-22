// Round 118–119 (owner 2026-12-22): «Поток по треку» said once in the home card's second line, ✕ back to the plain
// one; the share of new tracks; the release block in the tag editor; Genius songs in «Поиск»; the artist page from kept
// answers. HEARTH_DATA=<COPY of the data dir> node scripts/r119check.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "r119-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r119-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
const shot = (page, n) => page.screenshot({ path: path.join(out, n) });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  const row = page.locator(".track-row").first();
  await row.waitFor({ timeout: 60_000 });
  await row.click({ button: "right" });
  await page.getByText("Поток по треку", { exact: true }).click();
  await page.waitForFunction(() => window.__hearthPlayer().ctx?.source === "wave" && window.__hearthPlayer().ctx?.id != null, null, { timeout: 60_000 });
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  const card = page.locator("[data-flow-card]");
  await card.waitFor();
  await page.waitForTimeout(800);
  await card.screenshot({ path: path.join(out, "1-card-seeded.png") });
  const pills = await card.getByRole("button", { name: /^по «/ }).count();
  ok("the wave's name once in the card", pills === 1, `${pills}`);
  // the share of new tracks in the place of the word «Новое» while the slider moves
  const slider = card.locator("[data-home-novelty] input[type=range]");
  if (await slider.count()) {
    const b = await slider.boundingBox();
    await page.mouse.move(b.x + b.width * 0.3, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.6, b.y + b.height / 2, { steps: 5 });
    await card.screenshot({ path: path.join(out, "2-bubble.png") });
    ok("the share is shown", (await card.getByText(/^\d+%$/).count()) > 0);
    await page.mouse.up();
    await page.waitForTimeout(1600);
    ok("the word comes back", (await card.getByText(/^\d+%$/).count()) === 0);
    ok("moving the slider does not pause", await page.evaluate(() => window.__hearthPlayer().playing));
  } else console.log("skip: no slider in the card in this layout");
  await card.getByRole("button", { name: /^по «/ }).click();
  await page.waitForFunction(() => window.__hearthPlayer().ctx?.source === "wave" && window.__hearthPlayer().ctx?.id == null, null, { timeout: 60_000 }).then(
    () => ok("✕ → the plain «Поток»", true),
    () => ok("✕ → the plain «Поток»", false, JSON.stringify(window.__hearthPlayer?.())),
  );
  await page.waitForTimeout(1500);
  ok("still playing after ✕", await page.evaluate(() => window.__hearthPlayer().playing));
  await card.screenshot({ path: path.join(out, "3-card-plain.png") });
  // the tag editor with the release block
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  await row.click({ button: "right" });
  await page.getByText("Ещё", { exact: true }).hover();
  await page.getByText("Редактировать теги", { exact: true }).click();
  await page.getByText("Релиз", { exact: true }).waitFor();
  await shot(page, "4-editor.png");
  ok("release block", (await page.getByText("Альбом или сингл").count()) === 1);
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  // «Найти оригинал» on the re-upload's album, if the library has one
  const yt = await page.evaluate(async () => {
    const r = await fetch(`${window.hearth?.coreUrl ?? "http://127.0.0.1:47800"}/library/tracks`).then((x) => x.json());
    const t = r.find((x) => x.yt);
    return t ? { album: t.album_id, title: t.title } : null;
  });
  if (yt) {
    await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), yt.album);
    await page.getByText("Найти оригинал", { exact: true }).click();
    await page.getByText(/Станет так|не нашёл/).waitFor({ timeout: 90_000 });
    await page.waitForTimeout(800);
    await shot(page, "4b-original.png");
    const make = page.getByRole("button", { name: "Сделать так" });
    if (await make.count()) {
      await make.click();
      await page.getByText("Скачано с YouTube").waitFor({ state: "detached", timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(2500);
      await shot(page, "4c-original-done.png");
      ok("the album page went to the original", !(await page.getByText("Скачано с YouTube").count()));
    }
  } else console.log("skip: no YouTube re-upload in this library");
  // Genius songs in «Поиск»
  await page.evaluate(() => window.__hearthNav.go({ page: "search" }));
  const q = page.locator("input").first();
  await q.fill("Пошлая Молли Спать с тобой");
  const g = page.locator("[data-genius]");
  await g.waitFor({ timeout: 60_000 }).then(() => ok("Genius section", true), () => ok("Genius section", false));
  await page.waitForTimeout(800);
  await shot(page, "5-search-genius.png");
  // the artist page again after a restart: kept answers at once
  await page.evaluate(() => window.__hearthNav.go({ page: "artist", name: "Пошлая Молли" }));
  await page.getByRole("button", { name: /Об исполнителе/ }).waitFor({ timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(2500);
  await shot(page, "6-artist.png");
  await page.reload();
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const t0 = Date.now();
  await page.evaluate(() => window.__hearthNav.go({ page: "artist", name: "Пошлая Молли" }));
  await page.getByRole("button", { name: /Об исполнителе/ }).waitFor({ timeout: 30_000 });
  ok("description after a restart", true, `${Date.now() - t0} ms`);
  await page.waitForTimeout(300);
  await shot(page, "7-artist-again.png");
} finally {
  await app.close();
}
