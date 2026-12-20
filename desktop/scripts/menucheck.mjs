// Меню правой кнопки: короткое у трека, «Волна» и «Добавить в плейлист» у альбома, проверка на цензуру внутри «Не та версия…».
// Writes playlists: HEARTH_DATA=<COPY of the data dir, absolute paths in files.path_rel rewritten> node scripts/menucheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "menu-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-menu-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/censor-check", (r) => r.fulfill({ status: 409, contentType: "application/json", body: "{}" })); // no real search
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const core = await page.evaluate(() => window.hearth.coreUrl);
  const get = (p) => page.evaluate((u) => fetch(u).then((r) => r.json()), core + p);
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const menu = page.locator("div.fixed.z-50.min-w-56");
  const item = (t) => menu.locator("button", { hasText: t });
  const top = () => menu.locator(":scope > button, :scope > div > button").allInnerTexts();
  const player = () => page.evaluate(() => window.__hearthPlayer());
  const tracks = (await get("/library/tracks")).filter((t) => t.album_id);
  const byAlbum = Map.groupBy(tracks, (t) => t.album_id);
  const present = (t) => fs.existsSync(path.join(process.env.HEARTH_DATA, "library", (t.artists[0] ?? "").trim()));
  const [albumId, list] = [...byAlbum].find(([, l]) => l.length >= 4 && l.length <= 12 && l.every(present));
  await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), albumId);
  await page.waitForTimeout(800);

  // album
  await page.locator("h1").first().click({ button: "right" });
  console.log("album:", await top());
  await item("Добавить в плейлист").hover();
  await page.waitForTimeout(150);
  await shot("1-album");
  await item("+ Новый плейлист").click();
  await page.waitForTimeout(1200);
  const pl = (await get("/playlists")).find((p) => p.name === list[0].album);
  const items = pl ? (await get(`/playlists/${pl.id}`)).items : [];
  const order = [...list].sort((a, b) => (a.disc_no ?? 1) - (b.disc_no ?? 1) || (a.track_no ?? 999) - (b.track_no ?? 999)).map((t) => t.id);
  ok("new playlist = the album, in its order", JSON.stringify(items.map((t) => t.id)) === JSON.stringify(order), `${items.length} tracks`);
  await shot("2-playlist");
  await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), albumId);
  await page.waitForTimeout(600);
  await page.locator("h1").first().click({ button: "right" });
  await item("Добавить в плейлист").hover();
  await item(pl.name).last().click();
  await page.waitForTimeout(600);
  ok("again: says it is there", (await page.getByText(`Все эти треки уже есть в «${pl.name}»`).count()) > 0);
  ok("again: nothing added", (await get(`/playlists/${pl.id}`)).items.length === order.length);

  // track
  const t = list.find((x) => x.id === order[1]);
  const row = page.locator("main").getByText(t.title, { exact: true }).last();
  await row.click({ button: "right" });
  console.log("track:", await top());
  await item("Ещё").hover();
  await page.waitForTimeout(150);
  await shot("3-track");
  await item("Не та версия…").click();
  await page.locator("[data-complaint] button:has-text('Цензура')").click();
  await shot("4-censor");
  await page.locator("[data-complaint] button:has-text('Не уверен')").click();
  await page.waitForTimeout(400);
  ok("«Не уверен» starts the check", (await page.getByText("Проверить нельзя").count()) > 0 && !(await page.locator("[data-complaint]").count()));

  // waves
  await row.click({ button: "right" });
  await item("Волна по треку").click();
  await page.waitForFunction((id) => JSON.stringify(window.__hearthPlayer()).includes(`track:${id}`), t.id).catch(() => {});
  console.log("wave by track:", JSON.stringify(await player()).slice(0, 500));
  await shot("5-wave-track");
  await page.locator("h1").first().click({ button: "right" });
  await item("Волна по альбому").click();
  await page.waitForTimeout(6000);
  console.log("wave by album:", JSON.stringify(await player()).slice(0, 500));
  await shot("6-wave-album");
} finally {
  await app.close();
}
