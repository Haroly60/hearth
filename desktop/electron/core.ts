// Starts Hearth Core (Python) as a sidecar process and waits for /health.
import { app } from "electron";
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { isExperimental } from "./experimental";

export interface CoreHandle {
  url: string;
  /** Core answers only requests that carry it (core/hearth/api/guard.py): a site in a browser cannot reach it */
  key: string;
  /** the window's queue lives in it */
  queue: boolean;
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
    return { url: external, key: process.env.HEARTH_UI_KEY || "window", queue: process.env.HEARTH_QUEUE === "core", proc: null, stop() {} };
  }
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
  const [cmd, args] = packed
    ? [packed, ["serve", "--port", String(port)]]
    : fs.existsSync(venvBin)
      ? [venvBin, ["serve", "--port", String(port)]]
      : [findUv(), ["run", "--project", coreDir, "hearth", "serve", "--port", String(port)]];
  // the version: Core copies the database before a new one first opens it (core/hearth/backup.py)
  const extra: Record<string, string> = { HEARTH_APP_VERSION: app.getVersion() };
  if (packed) extra.HEARTH_BIN = path.join(process.resourcesPath, "bin");
  // the queue lives in Core (src/brain): so far only in experimental versions; HEARTH_QUEUE=core turns it on in a checkout, =window off
  const script = packed ? path.join(process.resourcesPath, "player-host.js") : path.join(appRoot, "dist-electron", "player-host.js");
  const want = process.env.HEARTH_QUEUE ?? (isExperimental(app.getVersion()) ? "core" : "window");
  const queue = want === "core" && fs.existsSync(script);
  if (queue) extra.HEARTH_PLAYER_JS = script;
  const proc = spawn(cmd, args, {
    cwd: coreDir,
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
  return {
    url,
    key,
    queue,
    proc,
    stop() {
      if (proc.killed || proc.pid === undefined) return;
      // Windows has no signals: kill uv together with the Python it started, or Core outlives the app
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"]);
      else proc.kill("SIGTERM");
    },
  };
}
