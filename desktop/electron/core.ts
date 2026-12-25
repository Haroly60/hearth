// Starts Hearth Core (Python) as a sidecar process and waits for /health.
import { app } from "electron";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { dataDir } from "./datadir";

export interface CoreHandle {
  url: string;
  /** Core answers only requests that carry it (core/hearth/api/guard.py): a site in a browser cannot reach it */
  key: string;
  /** the window's queue lives in it */
  queue: boolean;
  /** it makes the sound too: the music may play on without a window */
  sound: boolean;
  proc: ChildProcess | null;
  stop(): void;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitHealthy(url: string, timeoutMs: number, proc: ChildProcess | null): Promise<void> {
  const start = Date.now();
  let exited = false;
  proc?.once("exit", () => (exited = true));
  while (Date.now() - start < timeoutMs) {
    if (exited) throw new Error("Core exited during startup");
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Core did not become healthy at ${url}`);
}

function findUv(): string {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  const exe = process.platform === "win32" ? "uv.exe" : "uv";
  const candidates = [path.join(home, ".local", "bin", exe), path.join(home, ".cargo", "bin", exe), "/usr/bin/uv"];
  if (process.platform === "win32" && process.env.LOCALAPPDATA)
    candidates.unshift(path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", exe));
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return "uv";
}

/** winget puts uv/ffmpeg shims here; a shell opened before the install does not have it in PATH yet. */
function winPath(): Record<string, string> {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) return {};
  const links = path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links");
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "Path";
  return { [key]: `${process.env[key] ?? ""};${links}` };
}

export async function startCore(appRoot: string): Promise<CoreHandle> {
  // An already running Core (e.g. `hearth serve` on the hub) can be reused via env.
  const external = process.env.HEARTH_CORE_URL;
  if (external) {
    await waitHealthy(external, 10_000, null);
    return { url: external, key: process.env.HEARTH_UI_KEY || "window", queue: process.env.HEARTH_QUEUE === "core", sound: false, proc: null, stop() {} };
  }
  const back = await attach(appRoot);
  if (back) return back;
  const key = crypto.randomBytes(32).toString("hex");
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const exe = process.platform === "win32" ? ".exe" : "";
  // the installed app: Core frozen by PyInstaller in resources/core, ffmpeg / ffprobe / fpcalc in resources/bin
  const packed = app.isPackaged ? path.join(process.resourcesPath, "core", `hearth-core${exe}`) : null;
  const coreDir = packed ? path.dirname(packed) : path.resolve(appRoot, "..", "core");
  // The launcher / `make dev` already ran `uv sync`, so start the venv's entry point directly: a `uv run`
  // wrapper would stay alive next to Core for nothing (~25 MB). Fall back to uv when there is no venv yet.
  const venvBin = path.join(coreDir, ".venv", ...(process.platform === "win32" ? ["Scripts", "hearth.exe"] : ["bin", "hearth"]));
  // Windows, a git checkout: python.exe under a Core without a console would open one of its own on the screen; pythonw does not
  const pythonw = path.join(coreDir, ".venv", "Scripts", "pythonw.exe");
  const [cmd, args] = packed
    ? [packed, ["serve", "--port", String(port)]]
    : process.platform === "win32" && fs.existsSync(pythonw)
      ? [pythonw, ["-c", "from hearth.cli import main; main()", "serve", "--port", String(port)]]
    : fs.existsSync(venvBin)
      ? [venvBin, ["serve", "--port", String(port)]]
      : [findUv(), ["run", "--project", coreDir, "hearth", "serve", "--port", String(port)]];
  // the version: Core copies the database before a new one first opens it (core/hearth/backup.py)
  const extra: Record<string, string> = { HEARTH_APP_VERSION: app.getVersion() };
  if (packed) extra.HEARTH_BIN = path.join(process.resourcesPath, "bin");
  // the queue lives in Core (src/brain): HEARTH_QUEUE=window puts it back into the window
  const script = packed ? path.join(process.resourcesPath, "player-host.js") : path.join(appRoot, "dist-electron", "player-host.js");
  const want = process.env.HEARTH_QUEUE ?? "core";
  const queue = want === "core" && fs.existsSync(script);
  if (queue) extra.HEARTH_PLAYER_JS = script;
  // the sound is made by a program of Core's where there is one (built by `make -C audio` in a checkout); HEARTH_AUDIO= (empty): by the window
  // or, built by GitHub, in audio/bin: a PC with a checkout has no compiler
  const own = [`hearth-audio${exe}`, path.join("bin", `hearth-audio-${process.platform}-${process.arch}${exe}`)].map((f) => path.resolve(appRoot, "..", "audio", f)).find((f) => fs.existsSync(f));
  if (!packed && process.env.HEARTH_AUDIO === undefined && own) extra.HEARTH_AUDIO = own;
  const audio = process.env.HEARTH_AUDIO ?? extra.HEARTH_AUDIO ?? (packed ? path.join(process.resourcesPath, "bin", `hearth-audio${exe}`) : "");
  const sound = queue && !!audio && fs.existsSync(audio);
  extra.HEARTH_KEEPER = "1";
  extra.HEARTH_ICON = packed ? path.join(process.resourcesPath, "icon.png") : path.join(appRoot, "build", process.platform === "win32" ? "icon.ico" : "icon.png");
  extra.HEARTH_OPEN = JSON.stringify({ cmd: process.env.APPIMAGE ? [process.env.APPIMAGE] : [process.execPath, ...process.argv.slice(1)], cwd: process.env.APPIMAGE ? undefined : process.cwd() });
  const proc = spawn(cmd, args, {
    cwd: coreDir,
    detached: true, // it may stay when the window goes (Node on Windows ends its other children with itself)
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true, // started from a shortcut: no console window for Core
    // MALLOC_ARENA_MAX: glibc gives every thread (HTTP worker pool, ingest, sync…) its own malloc arena that is
    // rarely returned to the OS; two arenas are plenty for an I/O-bound service.
    // MALLOC_*_THRESHOLD_: fixed, else glibc raises them to 32 MB after the first big array and keeps every later one
    // (20 files compared: 95 MB held → 28, as fast).
    // PYTHONIOENCODING: on Windows a pipe is cp1251 — a title outside it in a log line raised and killed the
    // «Слушать целиком» lane (2026-12-06, «Ö/GOAT SYSTEM»); Core also reconfigures its streams itself
    env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8:backslashreplace", MALLOC_ARENA_MAX: "2", MALLOC_MMAP_THRESHOLD_: "262144", MALLOC_TRIM_THRESHOLD_: "262144", HEARTH_UI_KEY: key, ...extra, ...winPath() },
  });
  await waitHealthy(url, 60_000, proc);
  proc.unref();
  try {
    fs.writeFileSync(runningFile(), JSON.stringify({ url, key, pid: proc.pid, stamp: stampOf(appRoot), queue, sound }), { mode: 0o600 });
  } catch (e) {
    console.warn("[core] running.json:", e);
  }
  let ended = false;
  return { url, key, queue, sound, proc, stop: () => void (!ended && proc.pid !== undefined && ((ended = true), end(proc.pid))) };
}

/** `found`: a Core that was there before this window. Its tray icon may have opened the window, then we are its child, and so is the launcher
 * of «Перезапустить»: the whole tree ended, and Hearth never came back (owner 2026-12-25, three times). Its own children end by themselves. */
function end(pid: number, found = false) {
  fs.rmSync(runningFile(), { force: true });
  // Windows has no signals: kill uv together with the Python it started, or Core outlives the app
  // waited for: Node ends its children with itself on Windows, taskkill too, and Core stayed (2026-12-25, once in three on GitHub)
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), ...(found ? [] : ["/T"]), "/F"], { windowsHide: true, timeout: 5000 });
  else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* gone already */
    }
  }
}

/** The Core of this very Hearth: another version must not serve this window. */
const runningFile = () => path.join(dataDir(), "running.json");
function stampOf(appRoot: string): string {
  if (app.isPackaged) return app.getVersion();
  let t = 0;
  const look = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "__pycache__") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) look(p);
      else t = Math.max(t, fs.statSync(p).mtimeMs);
    }
  };
  look(path.resolve(appRoot, "..", "core", "hearth"));
  return `${appRoot} ${Math.round(Math.max(t, fs.statSync(path.join(appRoot, "dist-electron", "player-host.js"), { throwIfNoEntry: false })?.mtimeMs ?? 0))}`;
}

/** The music has played on without a window: the same Core gets one again. */
async function attach(appRoot: string): Promise<CoreHandle | null> {
  let r: { url: string; key: string; pid: number; stamp: string; queue: boolean; sound: boolean };
  try {
    r = JSON.parse(fs.readFileSync(runningFile(), "utf8"));
  } catch {
    return null;
  }
  const ask = (p: string, method = "GET") => fetch(r.url + p, { method, headers: { "X-Hearth-Key": r.key }, signal: AbortSignal.timeout(3000) });
  try {
    if (!(await ask("/player/state")).ok) return null; // some other program has the port: its pid is not ours to touch
  } catch {
    return null;
  }
  const same = r.stamp === stampOf(appRoot) && (process.env.HEARTH_QUEUE ?? "core") === (r.queue ? "core" : "window");
  if (same) {
    let ended = false;
    return { url: r.url, key: r.key, queue: r.queue, sound: r.sound, proc: null, stop: () => void (!ended && ((ended = true), end(r.pid, true))) };
  }
  await ask("/player/close?leave=true", "POST").catch(() => {});
  end(r.pid, true);
  for (let i = 0; i < 40; i++) {
    try {
      process.kill(r.pid, 0);
    } catch {
      break;
    }
    await new Promise((ok) => setTimeout(ok, 150));
  }
  return null;
}
