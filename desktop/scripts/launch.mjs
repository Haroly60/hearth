// Start Hearth like a normal app (desktop entry / Windows shortcut), no terminal:
//  1. bring dependencies up to date if an update changed them (uv sync, npm ci),
//  2. rebuild the UI if the sources are newer than the last build,
//  3. start Electron detached and exit. Output goes to <data>/logs/launch.log.
// A second click while Hearth runs just focuses the window (single-instance lock in main.ts).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.dirname(desktop);
const win = process.platform === "win32";
const home = os.homedir();

// shortcuts start us with a minimal PATH: add where uv / node / ffmpeg usually live
const extra = win
  ? [path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Links"), path.join(home, ".local", "bin")]
  : [path.join(home, ".local", "bin"), path.join(home, ".cargo", "bin"), "/usr/local/bin", "/usr/bin"];
const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
const env = { ...process.env, [pathKey]: [...extra, process.env[pathKey] ?? ""].join(path.delimiter) };
delete env.HEARTH_RENDERER_URL; // production build, no dev server
delete env.ELECTRON_RUN_AS_NODE;
if (!process.versions.electron) env.HEARTH_NODE = process.execPath; // for «Перезапустить» (main.ts): the shortcut knows where node is, PATH may not

const dataDir =
  process.env.HEARTH_DATA ??
  (win ? path.join(process.env.LOCALAPPDATA ?? home, "Hearth") : path.join(process.env.XDG_DATA_HOME ?? path.join(home, ".local/share"), "hearth"));
fs.mkdirSync(path.join(dataDir, "logs"), { recursive: true });
const logFile = path.join(dataDir, "logs", "launch.log");
// appended (a second click must not wipe the log of the launch still running), trimmed when large
if ((fs.statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > 1_000_000) fs.rmSync(logFile);
fs.appendFileSync(logFile, `--- ${new Date().toISOString()} launch pid ${process.pid}\n`);
const log = (s) => fs.appendFileSync(logFile, s.endsWith("\n") ? s : s + "\n");

function run(cmd, args, cwd) {
  log(`$ ${cmd} ${args.join(" ")}  (in ${cwd})`);
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", windowsHide: true, shell: win && cmd.endsWith(".cmd") });
  log((r.stdout ?? "") + (r.stderr ?? ""));
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed (${r.status ?? r.error})`);
}

let told = false;
/** Windows: a small window while components are brought and the interface is built — up to a minute with nothing on the screen looked like
 * a Hearth that had not started again (owner 2026-12-24). It goes with this process, or after five minutes. */
function busyWindow() {
  if (told) return;
  told = true;
  const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
# started hidden, a program has its first window hidden by Windows too: shown once more by hand (the one way of three that worked)
$w = Add-Type -Name W -Namespace Hearth -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);'
$f = New-Object System.Windows.Forms.Form
$f.Text = 'Hearth'; $f.ClientSize = New-Object System.Drawing.Size(400,110); $f.StartPosition = 'CenterScreen'
$f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false
try { $f.Icon = New-Object System.Drawing.Icon('${path.join(desktop, "build", "icon.ico").replace(/'/g, "''")}') } catch {}
$l = New-Object System.Windows.Forms.Label
$l.Text = 'Hearth обновляется и откроется сам. Обычно это занимает до минуты.'
$l.SetBounds(20,16,360,40); $f.Controls.Add($l)
$b = New-Object System.Windows.Forms.ProgressBar
$b.Style = 'Marquee'; $b.SetBounds(20,66,360,16); $f.Controls.Add($b)
$script:n = 0; $t = New-Object System.Windows.Forms.Timer; $t.Interval = 250
$t.Add_Tick({ $script:n++; if ($script:n -eq 1) { [void]$w::ShowWindow($f.Handle, 5) }; if ($script:n -gt 1200 -or -not (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue)) { $f.Close() } })
$t.Start(); [void]$f.ShowDialog()`;
  spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true, detached: false, stdio: ["ignore", "ignore", fs.openSync(logFile, "a")] }).on("error", () => {}).unref();
}

function notify(msg) {
  log(msg);
  if (win && !process.argv.includes("--build-only")) busyWindow();
  if (!win) spawn("notify-send", ["-a", "Hearth", "-i", path.join(desktop, "build", "icon.png"), "Hearth", msg], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

function newest(p) {
  let t = 0;
  const st = fs.statSync(p, { throwIfNoEntry: false });
  if (!st) return 0;
  if (!st.isDirectory()) return st.mtimeMs;
  for (const e of fs.readdirSync(p)) if (e !== "__pycache__") t = Math.max(t, newest(path.join(p, e)));
  return t;
}

// Hearth already open: Windows locks its files (npm ci → EPERM on electron.exe), and the second instance
// only focuses the window anyway — so start it straight away without touching dependencies or the build.
const alreadyRunning = () => running().length > 0;
function running() {
  if (!win) return [];
  const r = spawnSync("powershell", ["-NoProfile", "-Command",
    `@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${repo.replace(/'/g, "''")}', [StringComparison]::OrdinalIgnoreCase) -and $_.Name -eq 'electron.exe' }).ProcessId`],
    { encoding: "utf8", windowsHide: true });
  return (r.stdout ?? "").split(/\s+/).map(Number).filter((p) => p && p !== process.pid); // this may be Electron as node (main.ts)
}

// One launcher at a time (2026-12-05: a second click while the first launch was still installing ran a second
// npm install over it → «Electron failed to install correctly»). The lock holds the pid; a dead one is stale.
const lockFile = path.join(dataDir, "launch.lock");
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
function takeLock() {
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(lockFile, String(process.pid), { flag: "wx" });
      return true;
    } catch {
      const pid = Number(fs.readFileSync(lockFile, "utf8").trim() || 0);
      const age = Date.now() - (fs.statSync(lockFile, { throwIfNoEntry: false })?.mtimeMs ?? 0);
      if (pid && alive(pid) && age < 15 * 60_000) return false;
      fs.rmSync(lockFile, { force: true }); // stale: that launcher is gone
    }
  }
  return false;
}
function message(msg) {
  if (win)
    spawn("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${msg.replace(/'/g, "''")}', 'Hearth')`], { windowsHide: true, detached: true, stdio: "ignore" }).unref();
  else notify(msg);
}
const release = () => fs.rmSync(lockFile, { force: true });

/** node_modules/electron without its binary (an interrupted download): fetch it again instead of failing. */
function ensureElectron() {
  const dir = path.join(desktop, "node_modules", "electron");
  const ok = () => {
    try {
      const rel = fs.readFileSync(path.join(dir, "path.txt"), "utf8").trim();
      return fs.existsSync(path.join(dir, "dist", rel));
    } catch {
      return false;
    }
  };
  if (ok()) return;
  notify("Докачиваю Electron (прошлая установка прервалась)…");
  fs.rmSync(path.join(dir, "dist"), { recursive: true, force: true });
  fs.rmSync(path.join(dir, "path.txt"), { force: true });
  run(process.execPath, [path.join(dir, "install.js")], dir);
  if (!ok()) throw new Error("Electron не установился. Проверь интернет и запусти Hearth ещё раз");
}

/** The music has played on without a window and the program has been updated since: that Core goes, its files are to be replaced. */
async function endOldCore() {
  const file = path.join(dataDir, "running.json");
  const at = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  if (!at || Math.max(...["core/hearth", "core/uv.lock", "desktop/src", "desktop/electron", "audio/bin"].map((p) => newest(path.join(repo, p)))) < at) return;
  try {
    const { url, key, pid } = JSON.parse(fs.readFileSync(file, "utf8"));
    await fetch(`${url}/player/close?leave=true`, { method: "POST", headers: { "X-Hearth-Key": key }, signal: AbortSignal.timeout(4000) });
    log(`an older Core (${pid}) is asked to end`);
    for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 200));
  } catch {
    /* nobody there */
  }
}

// «Обновить и перезапустить»: the old instance passes its pid — wait until it (and its locks) are gone
const waitArg = process.argv.find((a) => a.startsWith("--wait-pid="));
if (waitArg) {
  const pid = Number(waitArg.slice("--wait-pid=".length));
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      break; // gone
    }
    if (i === 75) {
      log(`pid ${pid} does not end by itself: ended`); // 15 s: it hangs, and the new one would only «focus» it
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* gone just now */
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  // its windows and drawing processes may outlive it for a moment: taken for a running Hearth, nothing opened (owner 2026-12-25)
  for (let i = 0; i < 12 && running().length; i++) await new Promise((r) => setTimeout(r, 500));
  for (const p of running()) {
    log(`left behind: ${p}`);
    try {
      process.kill(p);
    } catch {
      /* gone */
    }
  }
  await new Promise((r) => setTimeout(r, win ? 1500 : 300)); // Core / file handles close after the window
  log(`restart after pid ${pid}`);
}

if (!takeLock()) {
  log("another launcher is still starting Hearth: nothing to do");
  message("Hearth уже запускается — подожди немного, окно откроется само.");
  process.exit(0);
}
process.on("exit", release);

try {
  if (alreadyRunning()) {
    log("Hearth is running: focusing it");
    const electron = (await import("electron")).default;
    spawn(electron, ["."], { cwd: desktop, env, detached: true, stdio: "ignore" }).unref();
    process.exit(0);
  }
  await endOldCore();
  // 1. dependencies (fast no-ops when nothing changed)
  run(win ? "uv.exe" : "uv", ["sync", "--quiet"], path.join(repo, "core"));
  // up to date = node_modules/.hearth-deps holds the hash of package-lock.json (dates lie after git pull)
  const want = createHash("sha256").update(fs.readFileSync(path.join(desktop, "package-lock.json"))).digest("hex").toUpperCase();
  const stampFile = path.join(desktop, "node_modules", ".hearth-deps");
  const have = fs.existsSync(stampFile) ? fs.readFileSync(stampFile, "utf8").trim().toUpperCase() : "";
  if (have !== want) {
    notify("Обновляю компоненты приложения…");
    // install, not ci: keeps correct packages (ci deletes everything — EPERM on a locked electron.exe)
    run(win ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], desktop);
    fs.writeFileSync(stampFile, want);
  }
  ensureElectron();
  // 2. UI build
  const stamp = path.join(desktop, "dist", ".built");
  const src = Math.max(
    ...["src", "electron", "index.html", "vite.config.ts", "package-lock.json", "scripts/build-main.mjs"].map((p) => newest(path.join(desktop, p))),
  );
  if (src > newest(stamp)) {
    notify("Собираю новую версию интерфейса, это займёт несколько секунд…");
    if (process.env.HEARTH_SLOW_BUILD) await new Promise((r) => setTimeout(r, Number(process.env.HEARTH_SLOW_BUILD))); // the check looks at the window
    const { build } = await import("vite");
    await build({ root: desktop, configFile: path.join(desktop, "vite.config.ts"), logLevel: "warn" });
    run(process.execPath, [path.join(desktop, "scripts", "build-main.mjs")], desktop);
    fs.writeFileSync(stamp, new Date().toISOString());
  }
  if (process.argv.includes("--build-only")) {
    log("build only: done");
    process.exit(0);
  }
  // 3. the app itself
  const electron = (await import("electron")).default; // the binary's path (node_modules/electron)
  const out = fs.openSync(path.join(dataDir, "logs", "app.log"), "a");
  // Wayland must be chosen on the command line (too late from main.ts); launchers may not pass XDG_SESSION_TYPE
  const args = !win && env.WAYLAND_DISPLAY ? ["--ozone-platform=wayland", "."] : ["."];
  for (let tries = 1; ; tries++) {
    const child = spawn(electron, args, { cwd: desktop, env, detached: true, stdio: ["ignore", out, out], windowsHide: false });
    child.unref();
    log(`started electron pid ${child.pid}`);
    if (!waitArg || tries === 3) break;
    // restarted by «Обновить и перезапустить»: the user waits for a window. One that ends at once found the old one still there
    const ended = await new Promise((ok) => {
      child.once("exit", (code) => ok(code ?? 0));
      child.once("error", (e) => ok(String(e)));
      setTimeout(() => ok(null), 6000);
    });
    if (ended === null) break;
    log(`it has ended at once (${ended}), again`);
    await new Promise((r) => setTimeout(r, 2000));
  }
} catch (e) {
  log(String(e?.stack ?? e));
  const msg = `Hearth не запустился: ${e.message}. Подробности: ${logFile}`;
  if (win) {
    spawnSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${msg.replace(/'/g, "''")}', 'Hearth')`], { windowsHide: true });
  } else notify(msg);
  process.exit(1);
}
