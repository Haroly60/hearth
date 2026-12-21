// README shot of the artist page (owner 2026-12-21): «Базовый» (the Genius header picture, blurred), the description
// unfolded, «Сначала альбомы»: albums and singles, then «Также звучит на». The accent from a track of the artist.
// The artist: photo and header picture of one mood, a 2–3 line description, a full but not endless page.
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir> ARTIST="White Punk" [TRACK="…"] [SHOT_W=1440 SHOT_H=900]
//        node scripts/readme-artist-shot.mjs <outDir>
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "readme-artist");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const W = Number(process.env.SHOT_W ?? 1440);
const H = Number(process.env.SHOT_H ?? 900);
const ARTIST = process.env.ARTIST ?? "White Punk";
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-readme-artist-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(40_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  try {
    const pid = app.process().pid;
    const wins = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString());
    const w = wins.find((x) => x.pid === pid);
    if (w) {
      if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
      execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), String(W)]);
      execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), String(H)]);
    }
  } catch (e) {
    console.log("niri sizing skipped:", e.message);
  }
  await page.evaluate(() => {
    localStorage.setItem("hearth.theme.v1", JSON.stringify({ pref: "auto", manualAccent: "#c8a26b", coverAccent: true }));
    localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, npMode: "viz", vizStyle: "circle", vizScale: 0.5 }));
    localStorage.setItem("hearth.look.active", "base");
    localStorage.removeItem("hearth.layout.v1");
  });
  await page.reload();
  await page.waitForSelector("nav button", { timeout: 60_000 });
  // the accent: a track of theirs, played from «Поиск» and paused (a long list on their page is virtual)
  await page.locator('nav button:has-text("Поиск"), nav button[title="Поиск"]').first().click();
  await page.fill("#search-input", `${process.env.TRACK ?? ""} ${ARTIST}`.trim());
  await page.waitForTimeout(600);
  await page.locator(".track-row", { hasText: ARTIST }).first().click({ position: { x: 12, y: 18 } });
  await page.waitForTimeout(1500);
  await page.keyboard.press("Space");
  await page.evaluate((name) => window.__hearthNav.go({ page: "artist", name }), ARTIST);
  await page.waitForSelector("main .track-row, main h2", { timeout: 60_000 });
  await page.locator("main button", { hasText: "Сначала альбомы" }).first().click().catch(() => {});
  await page.getByRole("button", { name: /Об исполнителе/ }).click();
  await page.mouse.move(W - 5, H / 2);
  await page.waitForTimeout(3000);
  await page.locator("main").evaluate((m) => (m.scrollTop = 0));
  // a copy of the data has its files as links outside it: «Файла … нет» is about the copy, not the app
  for (const b of await page.locator('[data-toast] button[title="Закрыть"]').all()) await b.click().catch(() => {});
  await page.waitForTimeout(500);
  console.log("css size", await page.evaluate(() => [innerWidth, innerHeight]));
  await page.screenshot({ path: path.join(out, `artist-${ARTIST.replace(/\W+/g, "_")}-${W}.png`) });
} finally {
  await app.close();
}
