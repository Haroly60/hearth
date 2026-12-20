// «Поделиться» from one Hearth to another (downloads a few songs for real).
// HEARTH_DATA=<COPY with «Twilight Duo»> FRIEND_DATA=<an empty data dir> node scripts/sharecheck.mjs <outDir> ["song 1" "song 2" …]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const { HEARTH_DATA, FRIEND_DATA } = process.env;
if (!HEARTH_DATA || !FRIEND_DATA) throw new Error("set HEARTH_DATA and FRIEND_DATA");
const out = path.resolve(process.argv[2]);
const songs = process.argv.slice(3);
fs.mkdirSync(out, { recursive: true });
const file = path.join(out, "Twilight Duo.hearth");
let bad = 0;
const ok = (name, v, info = "") => (console.log(v ? "ok  " : "FAIL", name, info), v || bad++);
async function open(data) {
  const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-share-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_DATA: data, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("page error", false, e.message));
  await page.waitForFunction(() => !!window.__hearthNav, null, { timeout: 90_000 });
  await page.waitForTimeout(1500);
  // the system dialogs and the clipboard of the desktop are left alone
  await app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, file);
  await page.evaluate(() => {
    window.__clip = "";
    navigator.clipboard.writeText = async (t) => void (window.__clip = t);
  });
  return { app, page, go: (r) => page.evaluate((r) => window.__hearthNav.go(r), r), shot: (n) => page.screenshot({ path: path.join(out, `${n}.png`) }) };
}

const texts = [];
{
  const { app, page, go, shot } = await open(HEARTH_DATA);
  const clip = () => page.evaluate(() => window.__clip);
  const share = async (what) => {
    await page.locator("button", { hasText: /^Поделиться/ }).last().hover();
    await page.waitForTimeout(250);
    await page.locator("button", { hasText: what }).click();
  };
  for (const s of songs) {
    await go({ page: "search" });
    await page.fill("#search-input", s);
    await page.waitForTimeout(1200);
    await page.locator("main .track-row").first().click({ button: "right" });
    if (!texts.length) {
      await page.locator("button", { hasText: /^Поделиться/ }).last().hover();
      await page.waitForTimeout(300);
      await shot("1-menu");
    }
    await page.evaluate(() => void (window.__clip = "")); // the note of the song before is still on the screen
    await share("Скопировать ссылку");
    await page.waitForFunction(() => !!window.__clip);
    texts.push(await clip());
  }
  ok("links of tracks", texts.every((t) => /hearth:2:/.test(t)), texts.map((t) => `${t.split("\n")[0]} (${t.length})`).join(" | "));
  await go({ page: "library", tab: "albums" });
  await page.waitForTimeout(800);
  const id = await page.evaluate(async () => (await (await fetch(`${window.hearth.coreUrl}/library/albums`)).json()).find((a) => a.title === "Twilight Duo").id);
  await go({ page: "album", id });
  await page.locator('button[title="Поделиться"]').click();
  await page.waitForTimeout(300);
  await shot("2-album");
  await page.locator("button", { hasText: "Скопировать ссылку" }).click();
  await page.waitForTimeout(700);
  ok("link of an album", (await clip()).startsWith("Twilight Duo\n"), `${(await clip()).length} characters`);
  await page.locator('button[title="Поделиться"]').click();
  await page.locator("button", { hasText: "Сохранить файлом" }).click();
  await page.waitForSelector("text=Файл готов");
  await shot("3-file");
  ok("file", fs.existsSync(file), `${(fs.statSync(file).size / 1048576).toFixed(0)} MB`);
  // a playlist of the same songs, by the right click in «Библиотека»
  await page.evaluate(async (songs) => {
    const f = async (m, p, b) => (await fetch(window.hearth.coreUrl + p, { method: m, headers: { "Content-Type": "application/json" }, body: b && JSON.stringify(b) })).json();
    const all = await f("GET", "/library/tracks");
    const { id } = await f("POST", "/playlists", { name: "Для друга" });
    await f("POST", `/playlists/${id}/items`, { track_ids: songs.map((s) => all.find((t) => t.title === s).id) });
  }, songs);
  await go({ page: "library", tab: "playlists" });
  await page.waitForSelector("main >> text=Для друга");
  await page.evaluate(() => void (window.__clip = ""));
  await page.locator("main >> text=Для друга").last().click({ button: "right" });
  await page.locator("button", { hasText: "Скопировать ссылку" }).click();
  await page.waitForFunction(() => !!window.__clip);
  texts.push(await clip());
  await app.close();
}
{
  const { app, page, go, shot } = await open(FRIEND_DATA);
  const core = (p) => page.evaluate(async (p) => (await fetch(window.hearth.coreUrl + p)).json(), p);
  const until = async (fn, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(500)) if (await fn()) return true;
    return false;
  };
  const rows = page.locator("[data-shared-row]");
  await go({ page: "friends" });
  await page.waitForTimeout(500);
  await page.locator("button", { hasText: "Открыть файл от друга" }).click();
  await page.waitForSelector("text=Альбом от друга");
  ok("album of 12 from the file", (await rows.count()) === 12);
  await shot("5-file-page");
  let t = Date.now();
  await rows.nth(2).click();
  ok("a track of the file plays", await until(async () => (await core("/library/tracks")).length === 0 && (await page.locator("button[title='Пауза']").count()) > 0, 30_000), `${Date.now() - t} ms`);
  await shot("6-file-plays");
  await page.locator("button", { hasText: "Добавить в библиотеку" }).click();
  ok("tracks of the file added", await until(async () => (await core("/library/tracks")).length === 12, 90_000));
  await page.waitForTimeout(2000);
  await shot("7-file-added");

  await go({ page: "search" });
  await page.waitForTimeout(400);
  await page.fill("#search-input", "hearth:1:eNq");
  await page.waitForSelector("text=скопирована не целиком");
  for (const [i, x] of texts.entries()) {
    await go({ page: "search" });
    await page.waitForTimeout(400);
    await page.fill("#search-input", x.replace(/\n/g, "")); // as a paste into a one-line field
    await page.waitForSelector(i === texts.length - 1 ? "text=Плейлист от друга" : "text=Трек от друга");
    await page.waitForTimeout(2500);
    await shot(`8-link-${i}`);
  }
  // the playlist: its second track plays and is not in the library
  const had = (await core("/library/tracks")).length;
  t = Date.now();
  await rows.nth(1).click();
  await page.waitForTimeout(1500);
  await shot("9-loading");
  ok("a track of the playlist plays", await until(async () => (await page.locator("[data-shared-row].text-accent").count()) === 1, 120_000), `${Date.now() - t} ms`);
  ok("the library did not change", (await core("/library/tracks")).length === had);
  await shot("10-plays");
  await page.locator("button", { hasText: "Добавить к себе" }).click();
  await page.waitForSelector("text=Открыть мой плейлист");
  await shot("11-adding");
  const pl = (await core("/playlists")).at(-1);
  ok("the same playlist, in order", await until(async () => (await core(`/playlists/${pl.id}`)).items.length === songs.length, 240_000), (await core(`/playlists/${pl.id}`)).items.map((x) => x.title).join(" | "));
  await page.waitForTimeout(3500);
  ok("the player does not offer to add it again", !(await page.locator("button", { hasText: /^\+ добавить$/ }).count()));
  await shot("12-added");
  await go({ page: "friends" });
  await page.waitForTimeout(700);
  await shot("13-friends");
  await go({ page: "home" });
  await page.waitForTimeout(1200);
  await shot("14-home");
  await app.close();
}
process.exit(bad ? 1 : 0);
