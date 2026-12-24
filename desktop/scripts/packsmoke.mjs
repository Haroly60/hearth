// The packaged app as a user has it (Windows, Linux), on GitHub's machine: Core starts, the queue lives in it, songs are imported, play,
// follow each other; closed in the middle and opened again it stands where it stood.
// node scripts/packsmoke.mjs <release/win-unpacked | release/linux-unpacked> <out dir>     (a throwaway data dir; ~1 min)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [dir, out] = process.argv.slice(2).map((p) => path.resolve(p));
fs.mkdirSync(out, { recursive: true });
const win = process.platform === "win32";
const exe = win ? ".exe" : "";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-pack-"));
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, typeof more === "string" ? more : JSON.stringify(more));
  if (!good) process.exitCode = 1;
};
const bin = path.join(dir, "resources", "bin");
const env = { ...process.env, HEARTH_DATA: path.join(tmp, "data"), HEARTH_BIN: bin };
delete env.HEARTH_QUEUE;
const music = path.join(tmp, "music");
fs.mkdirSync(music);
[330, 440, 550].forEach((f, i) =>
  execFileSync(path.join(bin, `ffmpeg${exe}`), ["-v", "error", "-f", "lavfi", "-i", `sine=frequency=${f}:duration=40`, "-metadata", `title=Проверка ${i + 1}`, "-metadata", "artist=Hearth", "-metadata", "album=Сборка", "-metadata", `track=${i + 1}`, path.join(music, `${i}.flac`)]));
execFileSync(path.join(dir, "resources", "core", `hearth-core${exe}`), ["library", "import", music, "--no-match"], { env, stdio: "inherit" });

const open = async () => {
  const app = await electron.launch({ executablePath: path.join(dir, win ? "Hearth.exe" : "hearth"), args: [`--user-data-dir=${path.join(tmp, "profile")}`, "--mute-audio", ...(win ? [] : ["--no-sandbox"])], env, timeout: 90_000 });
  app.process().stderr.on("data", (d) => /queue|Traceback|rror|xception/.test(String(d)) && console.log("  core:", String(d).slice(-700)));
  const page = await app.firstWindow({ timeout: 90_000 });
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  page.on("console", (m) => /queue/.test(m.text()) && console.log("  page:", m.text().slice(0, 400)));
  const t0 = Date.now();
  await page.waitForSelector("nav button", { timeout: 90_000 });
  console.log(`  the window is there after ${Date.now() - t0} ms`);
  return { app, page };
};
const p = (page) => page.evaluate(() => window.__hearthPlayer());
const till = async (page, name, f, a) =>
  page.waitForFunction(f, a, { timeout: 30_000 }).then(async () => ok(name, true), async () => ok(name, false, await p(page)));

let last;
{
  const { app, page } = await open();
  try {
    ok("the queue lives in Core", await page.evaluate(() => !!globalThis.__hearthMirror));
    await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
    const row = page.locator(".track-row", { hasText: "Проверка 3" }).first();
    await row.hover();
    await row.locator('button[title="Играть"]').first().click();
    await till(page, "it plays", () => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 2000);
    const first = (await p(page)).title;
    await page.screenshot({ path: path.join(out, "library.png") });
    await page.keyboard.press("Space");
    await till(page, "Space: paused", () => !window.__hearthPlayer().playing);
    await page.keyboard.press("Space");
    await till(page, "Space: plays", () => window.__hearthPlayer().playing);
    await page.evaluate(() => window.__hearthSeek(35_000));
    await till(page, "the end: the next one by itself", (t) => window.__hearthPlayer().title !== t && window.__hearthPlayer().positionMs > 1000, first);
    const second = (await p(page)).title;
    await page.keyboard.press("Control+ArrowRight");
    await till(page, "the next one by the keys", (t) => window.__hearthPlayer().title !== t && window.__hearthPlayer().positionMs > 500, second);
    await page.evaluate(() => window.__hearthSeek(20_000));
    await page.waitForTimeout(2000);
    last = await p(page);
  } finally {
    await app.close();
  }
}
{
  const { app, page } = await open();
  try {
    await till(page, "opened again: the queue is there", (n) => window.__hearthPlayer().queue === n, last.queue);
    const now = await p(page);
    ok("the same song at the same place, silent", now.title === last.title && !now.playing && Math.abs(now.positionMs - last.positionMs) < 2500, [last.title, last.positionMs, now.title, now.positionMs]);
    await page.keyboard.press("Space");
    await till(page, "and goes on", (ms) => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > ms + 500, now.positionMs);
    await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(out, "home.png") });
  } finally {
    await app.close();
  }
}
