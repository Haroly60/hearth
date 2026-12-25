// The packaged app as a user has it (Windows, Linux), on GitHub's machine: Core starts, the queue lives in it, songs are imported, play,
// follow each other; closed in the middle and opened again it stands where it stood.
// node scripts/packsmoke.mjs <release/win-unpacked | release/linux-unpacked> <out dir>     (a throwaway data dir; ~1 min)
// node scripts/packsmoke.mjs checkout <out dir>: the same for a git checkout (after `node scripts/launch.mjs --build-only`; ffmpeg in PATH)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const checkout = process.argv[2] === "checkout";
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
// the sound program plays to nobody: these machines have no sound card
const env = { ...process.env, HEARTH_SILENT: "1", HEARTH_DATA: path.join(tmp, "data"), ...(checkout ? {} : { HEARTH_BIN: bin }) };
delete env.HEARTH_QUEUE;
const music = path.join(tmp, "music");
fs.mkdirSync(music);
[330, 440, 550].forEach((f, i) =>
  execFileSync(checkout ? "ffmpeg" : path.join(bin, `ffmpeg${exe}`), ["-v", "error", "-f", "lavfi", "-i", `sine=frequency=${f}:duration=40`, "-metadata", `title=Проверка ${i + 1}`, "-metadata", "artist=Hearth", "-metadata", "album=Сборка", "-metadata", `track=${i + 1}`, path.join(music, `${i}.flac`)]));
execFileSync(checkout ? path.resolve("..", "core", ".venv", win ? "Scripts" : "bin", `hearth${exe}`) : path.join(dir, "resources", "core", `hearth-core${exe}`), ["library", "import", music, "--no-match"], { env, stdio: "inherit" });

const open = async () => {
  const app = await electron.launch({ executablePath: checkout ? (await import("electron")).default : path.join(dir, win ? "Hearth.exe" : "hearth"), args: [...(checkout ? ["."] : []), `--user-data-dir=${path.join(tmp, "profile")}`, "--mute-audio", ...(win ? [] : ["--no-sandbox"])], env, timeout: 90_000 });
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

const onScreen = () => (win ? execFileSync("powershell", ["-NoProfile", "-Command", "Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match 'python|hearth|ffmpeg|conhost|cmd|WindowsTerminal' } | ForEach-Object { $_.ProcessName + ' ' + $_.MainWindowTitle }"], { encoding: "utf8" }).split(/\r?\n/).filter(Boolean) : []);
const before = onScreen();
const running = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(env.HEARTH_DATA, "running.json"), "utf8"));
  } catch {
    return null;
  }
};
const ask = async (p, method = "GET") => {
  const r = running();
  return (await fetch(r.url + p, { method, headers: { "X-Hearth-Key": r.key } })).json();
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const cross = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
/** the keys over any program: pressed for real, with the window minimised and with none */
const hit = (vk) =>
  execFileSync("powershell", ["-NoProfile", "-Command", `$k = Add-Type -Name K -Namespace H -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, UIntPtr e);'; foreach ($v in 0x11,0x12,${vk}) { $k::keybd_event($v,0,0,[UIntPtr]::Zero) }; Start-Sleep -Milliseconds 80; foreach ($v in ${vk},0x12,0x11) { $k::keybd_event($v,0,2,[UIntPtr]::Zero) }`]);
const heard = async () => (await ask("/player/state")).heard;
const becomes = async (f) => {
  for (let i = 0; i < 40; i++, await new Promise((r) => setTimeout(r, 200))) if (f(await heard())) return true;
  return false;
};
async function overKeys(name) {
  const a = await heard();
  hit(0x27);
  ok(`${name}: Ctrl+Alt+→ is the next song`, await becomes((h) => h.id && h.id !== a.id), [a.id, (await heard()).id]);
  hit(0x20);
  ok(`${name}: Ctrl+Alt+Space pauses`, await becomes((h) => !h.playing));
  hit(0x20);
  ok(`${name}: and plays`, await becomes((h) => h.playing));
}

/** the window closed while music plays: Electron ends, the music does not; a new window finds it; on pause everything ends */
async function closeAndBack(app, page) {
  const st = await ask("/player/state");
  ok("the player is on the desktop without a window", st.desk && st.playing, st);
  if (!st.desk) return;
  const { pid } = running();
  if (win) {
    await page.evaluate((u) => fetch(u + "/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: '{"global_keys":true}' }), running().url);
    const { taken } = await ask("/player/state");
    ok("the keys over all windows are ours", taken?.length === 0, taken);
    // from the first of the three again: there must be a next one twice
    await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
    const row = page.locator(".track-row", { hasText: "Проверка 3" }).first();
    await row.hover();
    await row.locator('button[title="Играть"]').first().click();
    await till(page, "from the first one again", () => window.__hearthPlayer().playing && window.__hearthPlayer().index === 0 && window.__hearthPlayer().positionMs > 500);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    await overKeys("minimised");
  }
  const gone = new Promise((r) => app.process().once("exit", r));
  await cross(app);
  await page.locator("[data-close-ask] button:has-text('Закрыть окно')").click();
  await Promise.race([gone, new Promise((r) => setTimeout(r, 10_000))]);
  const t0 = (await page.evaluate(() => 0).catch(() => null)) === null;
  // the sound program itself is asked, not the queue's clock: that one runs on by itself (2026-12-24, a silent PC with a green check)
  const h1 = (await ask("/player/state")).heard;
  if (win) {
    // no black window of a console on the screen
    const seen = onScreen().filter((x) => !before.includes(x)).join(", ");
    ok("nothing of ours is on the screen", !seen, seen);
  }
  await new Promise((r) => setTimeout(r, 11_000));
  const h2 = (await ask("/player/state")).heard;
  ok("closed while it plays: the window has gone, the sound has not", t0 && alive(pid) && h2.alive && h2.ago < 7 && (h2.id !== h1.id || h2.pos > h1.pos + 4), [h1, h2]);
  if (win) await overKeys("no window");
  const w = await open();
  try {
    await till(w.page, "a new window: it still plays", () => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 0);
    ok("it is the same Core", running().pid === pid);
    await w.page.keyboard.press("Space");
    await till(w.page, "paused", () => !window.__hearthPlayer().playing);
    await w.page.waitForTimeout(700);
    await cross(w.app).catch(() => {});
    for (let i = 0; i < 60 && alive(pid); i++) await new Promise((r) => setTimeout(r, 200));
    ok("closed on pause: Core has ended too", !alive(pid));
  } finally {
    await Promise.race([w.app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  }
}

/** opened and closed in silence: nothing may stay behind */
async function openAndClose(times) {
  const stayed = [];
  for (let i = 0; i < times; i++) {
    const w = await open();
    const { pid } = running();
    await w.page.waitForTimeout(300 + 400 * i);
    await cross(w.app).catch(() => {});
    for (let k = 0; k < 60 && alive(pid); k++) await new Promise((r) => setTimeout(r, 200));
    if (alive(pid)) stayed.push(pid), process.kill(pid);
    await Promise.race([w.app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  }
  ok(`opened and closed ${times} times: no Core stays`, !stayed.length, stayed);
}
setTimeout(() => {
  ok("in time", false, "something hangs");
  const r = running();
  if (r && alive(r.pid)) process.kill(r.pid);
  process.exit(1);
}, 300_000).unref();

let last;
{
  const { app, page } = await open();
  try {
    ok("the queue lives in Core", await page.evaluate(() => !!globalThis.__hearthMirror));
    ok("the sound is Core's", await page.evaluate(() => !!globalThis.__hearthMirror?.sound));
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
    if (checkout && win) {
      // «Проверить обновления» replaces the files of the program while it plays
      const git = (...a) => execFileSync("git", ["-C", "..", ...a], { encoding: "utf8" });
      const exeFile = path.join("..", "audio", "bin", "hearth-audio-win32-x64.exe");
      let free = true;
      try {
        fs.rmSync(exeFile);
      } catch (e) {
        free = String(e);
      }
      if (free === true) git("checkout", "--", "audio/bin");
      ok("the sound program's file can be replaced while it plays", free === true && fs.existsSync(exeFile), String(free));
    }
    await page.evaluate(() => window.__hearthSeek(35_000));
    await till(page, "the end: the next one by itself", (t) => window.__hearthPlayer().title !== t && window.__hearthPlayer().positionMs > 1000, first);
    const second = (await p(page)).title;
    await page.waitForTimeout(2500); // the crossfade is over
    await page.evaluate(() => window.__hearthSeek(35_000));
    await till(page, "and the one after it", (t) => window.__hearthPlayer().title !== t && window.__hearthPlayer().index === 2 && window.__hearthPlayer().positionMs > 1000, second);
    await page.keyboard.press("Control+ArrowLeft");
    await till(page, "back by the keys", () => window.__hearthPlayer().index === 1 && window.__hearthPlayer().playing);
    await page.keyboard.press("Control+ArrowRight");
    await till(page, "the next one by the keys", () => window.__hearthPlayer().index === 2 && window.__hearthPlayer().positionMs > 500);
    await page.evaluate(() => window.__hearthSeek(20_000));
    await page.waitForTimeout(2000);
    last = await p(page);
  } finally {
    await app.close().catch(() => {});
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
    await closeAndBack(app, page);
  } finally {
    await app.close().catch(() => {});
  }
}
await openAndClose(4);
if (checkout && win && process.env.CI) {
  // «Обновить и перезапустить»: the interface is to be built anew, the window comes back by itself, and something is said meanwhile
  env.HEARTH_SLOW_BUILD = "9000";
  const w = await open();
  const old = running().pid;
  await w.page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  const row = w.page.locator(".track-row").first();
  await row.hover();
  await row.locator('button[title="Играть"]').first().click();
  await till(w.page, "it plays before the restart", () => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 500);
  const now = new Date();
  fs.utimesSync("src/main.tsx", now, now);
  let shown = false;
  spawn("powershell", ["-NoProfile", "-Command", "for ($i = 0; $i -lt 300; $i++) { if (Get-Process powershell | Where-Object { $_.MainWindowTitle -eq 'Hearth' }) { 'seen'; break }; Start-Sleep -Milliseconds 150 }"]).stdout.on("data", (d) => (shown ||= String(d).includes("seen")));
  await new Promise((r) => setTimeout(r, 2500)); // it is looking by now
  const t0 = Date.now();
  await w.page.evaluate(() => window.hearth.restart());
  const shot = path.join(out, "updating.png").replace(/'/g, "''");
  setTimeout(() => {
    try {
      console.log(execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${shot}'); Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ForEach-Object { '  ps ' + $_.ProcessId + ' parent ' + $_.ParentProcessId + ' ' + ($_.CommandLine -replace '\\s+',' ').Substring(0, [Math]::Min(120, $_.CommandLine.Length)) }; Get-Process powershell | ForEach-Object { '  win ' + $_.Id + ' h=' + $_.MainWindowHandle + ' [' + $_.MainWindowTitle + ']' }`], { encoding: "utf8" }));
    } catch (e) {
      console.log("shot:", String(e).slice(0, 500));
    }
  }, 11_000);
  let back = 0;
  while (!back && Date.now() - t0 < 120_000) {
    await new Promise((r) => setTimeout(r, 700));
    const r = running();
    if (r && r.pid !== old && alive(r.pid) && (await ask("/player/state").catch(() => null))) back = Date.now() - t0;
  }
  ok("«Перезапустить»: Hearth is back", !!back && !alive(old), `${Math.round(back / 1000)} s`);
  ok("and meanwhile it is said that it updates", shown);
  if (!back || !shown) console.log(fs.readFileSync(path.join(env.HEARTH_DATA, "logs", "launch.log"), "utf8").slice(-3000));
  // the launcher first: it opens Hearth again when that ends in its first seconds, and the copy left stood in the way of the next check
  execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'launch\\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { stdio: "ignore" });
  execFileSync("taskkill", ["/IM", "electron.exe", "/F", "/T"], { stdio: "ignore" });
}
const left = running();
if (left && alive(left.pid)) process.kill(left.pid);
process.exit();
