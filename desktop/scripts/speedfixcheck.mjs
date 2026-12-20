// files.play_rate (owner 2026-12-10): a sped-up upload plays slower, pitch with it; the bar says so.
// files.play_tempo: sped up with the pitch kept — Core streams a stretched copy, the player plays it at 1.
// HEARTH_DATA=<COPY of the data dir, one file with play_rate (or play_tempo) = 0.984> node scripts/speedfixcheck.mjs <out> <title> [rate|tempo] [file length, s]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "speedfix-shots");
const title = process.argv[3];
const tempo = process.argv[4] === "tempo";
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA || !title) throw new Error("HEARTH_DATA=<copy> node scripts/speedfixcheck.mjs <out> <title>");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-speedfix-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
  await page.getByPlaceholder("Найти в библиотеке").fill(title);
  await page.waitForTimeout(800);
  await page.getByText(title, { exact: true }).first().click(); // the title opens its album
  await page.locator("button[title='Играть'], button[title='Играть вперемешку']").first().click();
  await page.waitForFunction((t) => window.__hearthPlayer().title === t && window.__hearthEngine.duration() > 0, title, { timeout: 30_000 });
  const eng = () => page.evaluate(() => { const e = window.__hearthEngine; return { rate: e.cur?.source.playbackRate.value, dur: e.duration(), pos: e.position(), buf: e.cur?.buffer.duration }; });
  const a = await eng();
  ok(tempo ? "source plays at 1: the stream is stretched" : "source plays at the rate", Math.abs(a.rate - (tempo ? 1 : 0.984)) < 1e-3, JSON.stringify(a));
  // heard length: the file's length / 0.984 (argv[5] = the file's length in s; without it, from the buffer)
  const file = (Number(process.argv[5]) || (tempo ? NaN : a.buf)) / 0.984;
  ok("length is the heard length", Math.abs(a.dur - file) < 0.3, `${a.dur.toFixed(2)} vs ${file.toFixed(2)}`);
  await page.waitForTimeout(3000);
  const b = await eng();
  ok("position runs in heard seconds", Math.abs(b.pos - a.pos - 3) < 0.4, `${(b.pos - a.pos).toFixed(2)} s in 3 s`);
  await page.evaluate(() => window.__hearthEngine.seek(60));
  await page.waitForTimeout(300);
  const c = await eng();
  ok("seek lands where asked", Math.abs(c.pos - 60.3) < 0.3, c.pos.toFixed(2));
  const badge = page.locator("span[title^='Эта версия была']");
  ok("the bar says it", (await badge.count()) === 1 && (await badge.isVisible()), await badge.innerText());
  const why = (await badge.getAttribute("title")) ?? "";
  ok("the badge explains", why.includes("ускорена на 1,6 %") && why.includes(tempo ? "тон оставили прежним" : "вместе с тоном"), why);
  await page.screenshot({ path: path.join(out, "bar.png") });
} finally {
  await app.close();
}
