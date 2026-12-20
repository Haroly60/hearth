// Настройки → «Расположение» (owner 2026-12-06): the editor, a drag with the mouse, and the pages built from a
// layout (sidebar items, «Любимое» chips, library tabs; STAGE=2/3 — Главная, Поток, плеер, исполнитель, статистика).
// Opens pages only. Usage: npm run build && HEARTH_DATA=<copy of the data dir> node scripts/layoutcheck.mjs <outDir>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = path.resolve(process.argv[2] ?? "layoutcheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-layout-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 90_000 });
try {
  const { execFileSync } = await import("node:child_process");
  const pid = app.process().pid;
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), "1600"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), "1000"]);
  }
} catch {
  /* not niri */
}
await page.waitForTimeout(800);
const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
const shot = async (n, wait = 1000) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n);
};
const layout = () => page.evaluate(() => JSON.parse(localStorage.getItem("hearth.layout.v1") ?? "null"));

await nav("Настройки");
await page.locator("h2:has-text('Расположение')").scrollIntoViewIfNeeded();
await page.evaluate(() => document.querySelector("main").scrollBy({ top: -60 }));
await shot("editor");

// drag «Статистика» above «Главная» in the sidebar column
const col = page.locator("div.rounded-lg", { has: page.locator("text=Боковая панель") }).first();
const grip = (label) => col.locator("div.rounded-md", { hasText: label }).first().locator('button[title="Перетащить"]');
await col.evaluate((el) => el.scrollIntoView({ block: "start" }));
await page.waitForTimeout(300);
const a = await grip("Статистика").boundingBox();
const b = await grip("Главная").boundingBox();
console.log("grips", a, b);
await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
await page.mouse.down();
await page.mouse.move(a.x + a.width / 2, a.y - 10, { steps: 5 });
await page.mouse.move(b.x + b.width / 2, b.y + 2, { steps: 15 });
await page.mouse.up();
await page.waitForTimeout(400);
console.log("sidebar after drag:", (await layout())?.zones.sidebar.map((i) => i.id).join(" "));
// ⚙ of «Любимое»
await col.locator("div.rounded-md", { hasText: "исполнители, альбомы" }).first().locator('button[title="Настроить"]').click();
await shot("editor-opts", 400);

// a layout set directly: pinned tabs, hidden «Статистика», playlists first, albums tab first
await page.evaluate(() => {
  localStorage.setItem(
    "hearth.layout.v1",
    JSON.stringify({
      zones: {
        sidebar: [
          { id: "home" }, { id: "search" }, { id: "flow" }, { id: "lib-artists" }, { id: "lib-albums" }, { id: "library" },
          { id: "stats", hidden: true }, { id: "review" }, { id: "favorites", opts: { filter: "playlist" } },
        ],
        favorites: [{ id: "playlist" }, { id: "artist" }, { id: "album" }],
        library: [{ id: "albums" }, { id: "artists" }, { id: "tracks" }, { id: "playlists" }, { id: "liked", hidden: true }],
      },
      known: {},
    }),
  );
});
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await nav("Библиотека");
await shot("library-albums-first");
await nav("Исполнители");
await shot("pinned-artists");
await page.locator("nav button:has-text('Любимое')").click();
await shot("favorites-folded", 400);

// stage 2–3: Главная with other views, «Поток» without the sphere, player buttons, artist, stats
await page.evaluate(() => {
  const l = JSON.parse(localStorage.getItem("hearth.layout.v1"));
  l.zones.sidebar = l.zones.sidebar.map((i) => (i.id === "stats" ? { id: "stats" } : i));
  Object.assign(l.zones, {
    home: [
      { id: "recent", opts: { view: "row", count: 16 } },
      { id: "top-artists", opts: { view: "rank", count: 10 } },
      { id: "liked-tracks", opts: { view: "grid", rows: 1, count: 20 } },
      { id: "fav-albums", opts: { view: "row" } },
      { id: "new-releases", opts: { view: "grid", rows: 2 } },
      { id: "top-tracks", opts: { view: "rank" } },
      { id: "flow", hidden: true },
    ],
    flow: [{ id: "hero", opts: { view: "card" } }, { id: "discoveries", opts: { count: 6 } }, { id: "history", opts: { count: 6 } }],
    player: [{ id: "queue" }, { id: "volume" }, { id: "lyrics" }],
    artist: [{ id: "albums" }, { id: "tracks" }, { id: "appears" }, { id: "discography", hidden: true }],
    stats: [{ id: "tops" }, { id: "genres" }, { id: "sources" }, { id: "tiles" }, { id: "hours" }, { id: "days", hidden: true }],
  });
  localStorage.setItem("hearth.layout.v1", JSON.stringify(l));
});
await page.reload();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
await nav("Главная");
await shot("home-1", 2500);
for (let i = 2; i <= 4; i++) {
  await page.evaluate(() => document.querySelector("main").scrollBy({ top: 800 }));
  await shot(`home-${i}`, 600);
}
await nav("Поток");
await shot("flow-card", 1500);
await nav("Статистика");
await page.locator("main").getByText("Топ исполнителей").first().waitFor({ timeout: 20_000 }).catch(() => {});
await shot("stats", 1500);
await nav("Исполнители");
await page.locator("main .group.cursor-pointer, main button.group").first().click();
await shot("artist", 2000);
await nav("Настройки");
await page.locator("h2:has-text('Расположение')").scrollIntoViewIfNeeded();
await shot("editor-all", 600);
await page.evaluate(() => document.querySelector("main").scrollBy({ top: 900 }));
await shot("editor-all-2", 600);
await app.close();
