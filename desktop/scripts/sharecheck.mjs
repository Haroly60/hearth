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
  const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-share-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_DATA: data, HEARTH_RENDERER_URL: "" } });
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
  ok("links of tracks", texts.every((t) => /hearth:1:/.test(t)), texts.map((t) => `${t.split("\n")[0]} (${t.length})`).join(" | "));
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
  await app.close();
}
{
  const { app, page, go, shot } = await open(FRIEND_DATA);
  const lib = () => page.evaluate(async () => (await fetch(`${window.hearth.coreUrl}/library/tracks`)).json());
  await go({ page: "friends" });
  await page.waitForTimeout(500);
  await shot("4-friends");
  await page.locator("button", { hasText: "Открыть файл от друга" }).click();
  await page.waitForSelector("[data-shared] >> text=two sides");
  await shot("5-open-file");
  await page.locator("[data-shared] button", { hasText: "Добавить" }).click();
  await page.waitForSelector("text=от друга", { state: "visible" });
  await page.waitForSelector("[data-shared]", { state: "detached", timeout: 90_000 });
  const l = await lib();
  ok("tracks of the file", l.length === 12 && l.every((t) => t.cover && t.album === "Twilight Duo"), `${l.length}`);
  await go({ page: "search" });
  await page.fill("#search-input", "hearth:1:eNq");
  await page.waitForSelector("[data-shared] >> text=не целиком");
  await page.keyboard.press("Escape");
  for (const [i, t] of texts.entries()) {
    await go({ page: "search" });
    await page.waitForTimeout(400);
    await page.fill("#search-input", t.replace(/\n/g, "")); // as a paste into a one-line field
    await page.waitForSelector("[data-shared] button:has-text('Добавить')");
    if (!i) await shot("6-open-link");
    await page.locator("[data-shared] button", { hasText: "Добавить" }).click();
    await page.waitForSelector("[data-shared]", { state: "detached" });
  }
  await page.waitForTimeout(1500);
  await shot("7-adding");
  const items = () => page.evaluate(async () => (await fetch(`${window.hearth.coreUrl}/ingest`)).json());
  for (const end = Date.now() + 240_000; Date.now() < end; await page.waitForTimeout(2000)) if ((await items()).every((x) => !["queued", "resolving", "searching", "downloading"].includes(x.status))) break;
  for (const x of await items()) ok("song by link", x.status === "done", `${/у друга/.test(JSON.stringify(x)) ? "the friend's version" : "ANOTHER version (YouTube refuses at times)"}: ${x.query}: ${x.status}, ${x.candidate_json?.source}, ${JSON.stringify(x.reasons_json ?? x.reasons)}`);
  await app.close();
}
process.exit(bad ? 1 : 0);
