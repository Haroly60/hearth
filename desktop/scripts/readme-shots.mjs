// README screenshots (task 2.4): real library, a fixed 1440×900 window, a different cover accent per shot,
// no empty areas. Usage: npm run build && node scripts/readme-shots.mjs [outDir]  → PNGs (encode separately).
// On niri the window is made floating and sized through `niri msg` (tiling would decide its size otherwise).
// Post-processing (crop / encode) is done separately (see PROGRESS: README screenshots).
// Audio is muted with --mute-audio: the visualizer still gets the signal.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "readme-shots");
fs.mkdirSync(out, { recursive: true });
const W = Number(process.env.SHOT_W ?? 1440);
const H = Number(process.env.SHOT_H ?? 900);

const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-readme-"));
const app = await electron.launch({
  executablePath: electronBin,
  args: [`--user-data-dir=${profile}`, "--mute-audio", "."],
  env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" },
});
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

// a floating window of a known size
try {
  const pid = app.process().pid;
  const wins = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString());
  const w = wins.find((x) => x.pid === pid) ?? wins.find((x) => x.app_id === "hearth" || x.app_id === "electron");
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), String(W)]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), String(H)]);
  }
} catch (e) {
  console.log("niri sizing skipped:", e.message);
}
await page.waitForTimeout(800);
console.log("css size", await page.evaluate(() => [innerWidth, innerHeight]));

// accent from the cover of what plays; queue closed; artist photos on for the run (restored at the end)
await page.evaluate(() => {
  localStorage.setItem("hearth.theme.v1", JSON.stringify({ pref: "auto", manualAccent: "#c8a26b", coverAccent: false }));
  localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, npMode: "viz", vizStyle: "circle", vizScale: 0.5 }));
  // «Базовый» as it comes with Hearth (the data copy may bring an interface of its own)
  localStorage.setItem("hearth.look.active", "base");
});
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
const CORE = await page.evaluate(() => window.hearth.coreUrl);
// Core answers only the Hearth window: ask from inside it
const core = (method, p, body) =>
  page.evaluate(([m, u, b]) => fetch(u, { method: m, headers: { "content-type": "application/json" }, body: b }).then((r) => r.json()), [method, CORE + p, body ? JSON.stringify(body) : undefined]);
const settings0 = await core("GET", "/settings");
await core("PATCH", "/settings", { artist_photos: true });


async function shot(name, clipToContent = false) {
  await page.waitForTimeout(1200);
  for (const b of await page.locator('[data-toast] button[title="Закрыть"]').all()) await b.click().catch(() => {}); // toasts
  await page.waitForTimeout(400);
  let clip;
  if (clipToContent) {
    // cut the empty bottom of a short page: up to the last content block + margin, keep the player bar
    const h = await page.evaluate(() => {
      const m = document.querySelector("main");
      const last = [...m.querySelectorAll("section, h1, h2, .grid")].reduce((b, el) => Math.max(b, el.getBoundingClientRect().bottom), 0);
      return Math.min(innerHeight, Math.ceil(last + 28));
    });
    clip = h < (await page.evaluate(() => innerHeight)) - 120 ? { x: 0, y: 0, width: W, height: h } : undefined;
  }
  await page.screenshot({ path: path.join(out, `${name}.png`), clip });
  console.log("shot", name);
}

const nav = async (label) => {
  await page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
  await page.waitForTimeout(400);
};

/** play a library track by title (+ artist) (search → double click), keep playing */
async function play(title, artist = "") {
  await page.evaluate(() => window.__hearthNav.go({ page: "search" })); // «Базовый» has no such button in the sidebar
  await page.fill("#search-input", `${title} ${artist}`.trim());
  await page.waitForTimeout(400);
  let row = page.locator(".track-row", { hasText: title });
  if (artist) row = row.filter({ hasText: artist });
  await row.first().click({ position: { x: 12, y: 18 } });
  await page.waitForTimeout(1500);
}

// → is +5 s
const seekTo = async (sec) => {
  for (let i = 0; i < Math.round(sec / 5); i++) await page.keyboard.press("ArrowRight");
};

// 1. home — a calm light blue: the accent from the cover of what plays (owner 2026-12-25: no acid colours)
await page.evaluate(() => localStorage.setItem("hearth.theme.v1", JSON.stringify({ pref: "auto", manualAccent: "#c8a26b", coverAccent: true })));
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await play("в твоей голове", "хочуспать");
await page.fill("#search-input", ""); // the field on «Главная» keeps the query
await nav("Главная");
await page.waitForSelector("text=Поток новинок", { timeout: 240_000 }).catch(() => console.log("no «Новые релизы»"));
await page.locator("main").evaluate((m) => (m.scrollTop = 0));
await shot("home", true);
if (process.env.ONLY_HOME) { // HEARTH_DATA=<copy> ONLY_HOME=1: just the main shot
  await core("PATCH", "/settings", { artist_photos: settings0.artist_photos });
  await app.close();
  process.exit(0);
}

// the rest: the accent follows the cover, a different colour per shot
await page.evaluate(() =>
  localStorage.setItem("hearth.theme.v1", JSON.stringify({ pref: "auto", manualAccent: "#c8a26b", coverAccent: true })),
);
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

// («Сейчас играет» shots: scripts/readme-viz-shots.mjs)
// 4. artist page — pink TRAXXXMANIA, real photos
await play("TRAXXXMANIA");
await page.keyboard.press("Space");
await page.evaluate(() => window.__hearthNav.go({ page: "search" }));
await page.fill("#search-input", "GONE.Fludd");
await page.locator("main button", { hasText: /^GONE\.Fludd\s*·/ }).first().click();
await page.waitForTimeout(800);
await page.locator("main button", { hasText: "Сначала альбомы" }).first().click().catch(() => {});
await shot("artist");

// 5. «Поток» — teal
await play("Не моя");
await page.keyboard.press("Space");
await page.evaluate(() => window.__hearthNav.go({ page: "flow" }));
await shot("flow");

// 6. stats — blue
await play("в твоей голове");
await page.keyboard.press("Space");
await nav("Статистика");
await shot("stats");

// 7. search: «Какой это трек?» — red
await play("FA1RYTALE");
await page.keyboard.press("Space");
await page.evaluate(() => window.__hearthNav.go({ page: "search" }));
await page.fill("#search-input", "Pharaoh Идол");
await page.locator("button:has-text('Найти «')").click();
await page.waitForSelector("text=Громкость предпрослушивания", { timeout: 20000 });
await page.waitForTimeout(2500);
await page.locator("text=Какой это трек?").scrollIntoViewIfNeeded();
await shot("search-picker");

await core("PATCH", "/settings", settings0);
await app.close();
