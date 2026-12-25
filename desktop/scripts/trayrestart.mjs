// Windows, a git checkout, on GitHub's machine (owner 2026-12-25: «Обновить и перезапустить», and nothing opened again, twice): the window was
// closed while music played, opened by the icon in the tray — Core's child from then on — and restarted from there.
// node scripts/trayrestart.mjs     (after `node scripts/launch.mjs --build-only`; ends every electron.exe; ~1 min)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

if (process.platform !== "win32" || !process.env.CI) throw new Error("only for GitHub's Windows machine");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-tray-"));
const env = { ...process.env, HEARTH_SILENT: "1", HEARTH_DATA: path.join(tmp, "data") };
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const running = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(env.HEARTH_DATA, "running.json"), "utf8"));
  } catch {
    return null;
  }
};
let why;
const until = async (f, ms = 60_000) => {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(400)) {
    const r = await Promise.resolve().then(f).catch((e) => ((why = e), null));
    if (r) return r;
  }
  return null;
};
const state = async () => {
  const r = running();
  return (await fetch(r.url + "/player/state", { headers: { "X-Hearth-Key": r.key }, signal: AbortSignal.timeout(2000) })).json();
};
const window_ = () =>
  until(async () => {
    // a port of its own for each window: the second one could not have the port of the first
    const port = fs.readFileSync(path.join(tmp, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 3000 });
    const page = b.contexts()[0].pages().find((p) => !p.url().startsWith("devtools"));
    await page.waitForSelector("nav button", { timeout: 8000, state: "attached" });
    return page;
  });
const tree = () => execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'electron|python|node|hearth' } | ForEach-Object { '  ' + $_.ProcessId + ' <- ' + $_.ParentProcessId + ' ' + $_.Name + ' ' + ($_.CommandLine -replace '\\s+',' ') }"], { encoding: "utf8" });

const music = path.join(tmp, "music");
fs.mkdirSync(music);
for (const i of [1, 2]) execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `sine=frequency=${300 * i}:duration=240`, "-metadata", `title=T${i}`, "-metadata", "artist=A", path.join(music, `${i}.flac`)]);
execFileSync(path.resolve("..", "core", ".venv", "Scripts", "hearth.exe"), ["library", "import", music, "--no-match"], { env, stdio: "inherit" });
try {
  const electron = (await import("electron")).default;
  const first = spawn(electron, [".", `--user-data-dir=${path.join(tmp, "profile")}`, "--mute-audio", "--remote-debugging-port=0"], { env, detached: true, stdio: "ignore" });
  first.unref();
  let page = await window_();
  await page.evaluate(() => fetch(`${window.hearth.coreUrl}/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: '{"keep_told":true,"keep_playing":true}' }));
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  const row = page.locator(".track-row").first();
  await row.hover();
  await row.locator('button[title="Играть"]').first().click();
  ok("it plays", !!(await until(async () => (await state()).playing, 20_000)));
  const core = running().pid;
  const oldUrl = running().url;
  await page.evaluate(() => window.hearth.win.close()).catch(() => {});
  ok("the window has gone, the music plays", !!(await until(async () => first.exitCode !== null && (await state()).playing, 20_000)));
  fs.rmSync(path.join(tmp, "profile", "DevToolsActivePort"), { force: true });
  await sleep(3500); // the icon is shown
  // a click on the icon, as Windows tells it to Core's hidden window
  execFileSync("powershell", ["-NoProfile", "-Command", `$k = Add-Type -Name T -Namespace H -PassThru -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string n); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr a, IntPtr b);'; $h = $k::FindWindow('HearthTray', 'Hearth'); $k::PostMessage($h, WM_TRAY, [IntPtr]1, [IntPtr]0x202)`.replace("WM_TRAY", process.env.WM_TRAY ?? "0x8001")], { stdio: "inherit" });
  page = await window_();
  ok("the icon opens the window of the same Core", !!page && running().pid === core && alive(core), page ? "" : String(why));
  console.log(tree());
  const now = new Date();
  fs.utimesSync("src/main.tsx", now, now); // as after an update: the interface is to be built
  const t0 = Date.now();
  await page.evaluate(() => window.hearth.restart()).catch(() => {});
  const back = await until(async () => running()?.pid !== core && running() && alive(running().pid) && (await state()), 90_000);
  ok("«Перезапустить» from there: Hearth is back", !!back && !alive(core), `${Math.round((Date.now() - t0) / 1000)} s`);
  ok("the old Core has ended", !(await fetch(oldUrl + "/health", { signal: AbortSignal.timeout(2000) }).catch(() => null)));
  console.log(tree(), fs.readFileSync(path.join(env.HEARTH_DATA, "logs", "launch.log"), "utf8").slice(-1500));
} finally {
  try {
    // the launcher first: it opens Hearth again when that ends in its first seconds, and the copy left stood in the way of the next check
    execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'launch\\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { stdio: "ignore" });
    execFileSync("taskkill", ["/IM", "electron.exe", "/F", "/T"], { stdio: "ignore" });
  } catch {
    /* none */
  }
  const r = running();
  if (r && alive(r.pid)) process.kill(r.pid);
}
process.exit();
