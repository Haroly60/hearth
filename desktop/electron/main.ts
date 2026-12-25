import { app, BrowserWindow, dialog, ipcMain, screen, session, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { autostartEnabled, autostartSupported, setAutostart } from "./autostart";
import { type CoreHandle, startCore } from "./core";
import { takeOver } from "./migrate";
import { type NowPlaying, setupMpris } from "./mpris";
import { setupUiState } from "./uistate";
import { setupUpdater } from "./updater";
import { collectSources, type ThemeSource, watchTheme } from "./theme";

// Wayland-native on niri; X11 fallback elsewhere.
app.commandLine.appendSwitch("ozone-platform-hint", "auto");
app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations");
// Web Audio keeps playing when the window is hidden/occluded.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.setName("Hearth");
// other data (HEARTH_DATA), another window's storage: a trial on an empty folder wiped the queue kept in the real one (2026-12-25)
if (process.env.HEARTH_DATA && !app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", path.join(process.env.HEARTH_DATA, "window"));
// Ubuntu 24.04+ without a usable Chromium sandbox: the Linux launcher passes --no-sandbox (scripts/after-pack.cjs)
// the desktop entry is hearth.desktop: lets niri / the launcher match the window to it (icon, app_id)
if (process.platform === "linux") app.setDesktopName("hearth.desktop");
if (process.platform === "win32") app.setAppUserModelId("Hearth"); // taskbar grouping / pinning

// one Hearth at a time: clicking the shortcut again just brings the window up
const primary = app.requestSingleInstanceLock();
if (!primary) app.exit(0);
app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

let win: BrowserWindow | null = null;
let core: CoreHandle | null = null;
const appRoot = app.getAppPath();

// Window size/position survive restarts (Windows; on niri the compositor decides anyway).
interface WinState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
  /** the monitor it was on (Windows: display ids are stable while the monitor is connected) */
  display?: number;
}
const stateFile = () => path.join(app.getPath("userData"), "window-state.json");

function loadWinState(): WinState {
  const def = { width: 1400, height: 880, maximized: false };
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), "utf8")) as WinState;
    if (!(s.width >= 900 && s.height >= 560)) return def;
    if (s.x === undefined || s.y === undefined) return s;
    // same monitor as last time (by id, else the one under the saved position); if it is gone, the primary one
    const displays = screen.getAllDisplays();
    const d =
      displays.find((x) => x.id === s.display) ??
      displays.find((x) => {
        const b = x.bounds;
        return s.x! + s.width / 2 >= b.x && s.x! + s.width / 2 < b.x + b.width && s.y! + 20 >= b.y && s.y! + 20 < b.y + b.height;
      }) ??
      screen.getPrimaryDisplay();
    // fit the window into that monitor's work area (a smaller / rescaled monitor would cut it off)
    const a = d.workArea;
    const width = Math.min(s.width, a.width);
    const height = Math.min(s.height, a.height);
    const x = Math.min(Math.max(s.x, a.x), a.x + a.width - width);
    const y = Math.min(Math.max(s.y, a.y), a.y + a.height - height);
    return { ...s, x, y, width, height, display: d.id };
  } catch {
    return def;
  }
}

function trackWinState(w: BrowserWindow) {
  let t: NodeJS.Timeout | null = null;
  const save = () => {
    if (w.isDestroyed() || w.isMinimized()) return;
    const b = w.getNormalBounds();
    const s: WinState = {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      maximized: w.isMaximized(),
      display: screen.getDisplayMatching(b).id,
    };
    try {
      fs.writeFileSync(stateFile(), JSON.stringify(s));
    } catch {
      /* read-only profile: not worth an error */
    }
  };
  const later = () => {
    if (t) clearTimeout(t);
    t = setTimeout(save, 400);
  };
  for (const ev of ["resize", "move", "maximize", "unmaximize"] as const) w.on(ev as "resize", later);
  w.on("close", save);
}

async function createWindow() {
  try {
    core = await startCore(appRoot);
    const { url, key } = core;
    if (!core.sound) mpris = setupMpris(() => win, () => app.quit());
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${url}/*`, `${url.replace(/^http/, "ws")}/*`] }, (d, cb) =>
      cb({ requestHeaders: { ...d.requestHeaders, "X-Hearth-Key": key } }),
    );
  } catch (e) {
    dialog.showErrorBox("Hearth", `Не удалось запустить Core:\n${(e as Error).message}`);
    app.quit();
    return;
  }
  const isLinux = process.platform === "linux";
  const ws = loadWinState();
  win = new BrowserWindow({
    width: ws.width,
    height: ws.height,
    ...(ws.x !== undefined && ws.y !== undefined ? { x: ws.x, y: ws.y } : {}),
    minWidth: 900,
    minHeight: 560,
    icon: path.join(appRoot, "build", process.platform === "win32" ? "icon.ico" : "icon.png"),
    backgroundColor: "#0e0e10",
    // niri draws borders itself; avoid client-side decorations on Linux.
    frame: !isLinux,
    titleBarStyle: isLinux ? undefined : "hidden",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(appRoot, "dist-electron/preload.cjs"),
      additionalArguments: [`--hearth-core=${core.url}`, ...(core.queue ? ["--hearth-queue=core"] : []), ...(process.env.HEARTH_LOOK ? [`--hearth-look=${process.env.HEARTH_LOOK}`] : []), ...(app.isPackaged ? [`--hearth-packaged=${app.getVersion()}`] : [])],
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  win.on("close", (e) => {
    if (quitting || !core?.sound) return;
    e.preventDefault();
    void closeWindow();
  });
  // Windows with mixed DPI: constructor x/y can land on the wrong monitor — set the bounds again
  if (ws.x !== undefined && ws.y !== undefined && process.platform === "win32")
    win.setBounds({ x: ws.x, y: ws.y, width: ws.width, height: ws.height });
  win.once("ready-to-show", () => {
    if (ws.maximized) win?.maximize();
    win?.show();
  });
  // macOS: our own buttons on the right, as everywhere; the system's three would lie over the logo
  if (process.platform === "darwin") win.setWindowButtonVisibility(false);
  trackWinState(win);
  // the drawings stop while nobody can see them (src/lib/shown.ts). Not on Linux: Wayland does not tell when a minimised
  // window is back, and its compositor stops the frames anyway
  if (!isLinux) {
    const tell = (v: boolean) => () => win?.webContents.send("win:shown", v);
    win.on("minimize", tell(false));
    win.on("hide", tell(false));
    win.on("restore", tell(true));
    win.on("show", tell(true));
    win.on("focus", tell(true)); // whatever was missed
  }
  // Ctrl+= / Ctrl+- / Ctrl+0: the renderer owns the scale (saved in settings, clamped 80–150 %);
  // preventDefault keeps Chromium's default menu zoom from changing it behind our back
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown" || !(input.control || input.meta) || input.alt) return;
    const dir = { "=": 1, "+": 1, "-": -1, _: -1, "0": 0 }[input.key];
    if (dir === undefined) return;
    e.preventDefault();
    win?.webContents.send("ui:zoom", dir);
  });

  const devUrl = process.env.HEARTH_RENDERER_URL;
  if (devUrl) {
    // the dev server may still be warming up: retry instead of leaving a blank window
    for (let i = 0; ; i++) {
      try {
        await win.loadURL(devUrl);
        break;
      } catch (e) {
        if (i >= 20) {
          dialog.showErrorBox("Hearth", `Не открывается интерфейс ${devUrl}:\n${(e as Error).message}`);
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  } else {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [
            "default-src 'self'; img-src 'self' data: blob: http://127.0.0.1:* https://*.dzcdn.net https://*.sndcdn.com https://images.genius.com https://images.rapgenius.com; media-src 'self' blob: http://127.0.0.1:* https://*.dzcdn.net; " +
              "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*; style-src 'self' 'unsafe-inline'; script-src 'self'",
          ],
        },
      });
    });
    await win.loadFile(path.join(appRoot, "dist/index.html"));
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("closed", () => (win = null));
}

let themeSources: ThemeSource[] = [];
app.whenReady().then(() => {
  watchTheme((sources) => {
    themeSources = sources;
    win?.webContents.send("theme:update", sources);
  });
});
ipcMain.handle("theme:get", () => (themeSources.length ? themeSources : collectSources()));

// with the sound in Core that is Core's (core/hearth/player/desk.py): it is there without a window too
let mpris: { update(np: NowPlaying): void } | null = null;
ipcMain.on("mpris:update", (_e, np: NowPlaying) => mpris?.update(np));
ipcMain.handle("shell:showInFolder", (_e, p: string) => shell.showItemInFolder(p));
ipcMain.handle("dialog:pickFolder", async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
const SHARE = [{ name: "Hearth", extensions: ["hearth"] }];
ipcMain.handle("dialog:saveShare", async (_e, name: string) => {
  const r = await dialog.showSaveDialog(win!, { defaultPath: path.join(app.getPath("downloads"), `${name}.hearth`), filters: SHARE });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle("dialog:openShare", async () => {
  const r = await dialog.showOpenDialog(win!, { defaultPath: app.getPath("downloads"), properties: ["openFile"], filters: SHARE });
  return r.canceled ? null : r.filePaths[0];
});
// the layout needs ~900×560 CSS px: a bigger scale needs a bigger window (but never more than the screen)
ipcMain.on("ui:scale", (_e, f: number) => {
  if (!win || !(f > 0)) return;
  const area = screen.getDisplayMatching(win.getBounds()).workAreaSize;
  win.setMinimumSize(Math.min(Math.round(900 * Math.max(1, f)), area.width), Math.min(Math.round(560 * Math.max(1, f)), area.height));
});
// «Обновить и перезапустить»: the launcher (deps, UI build) starts us again once this process is gone.
// Dev (Vite renderer): no launcher — the caller is told to restart by hand.
ipcMain.handle("app:restart", async () => {
  if (app.isPackaged) {
    app.relaunch();
    setTimeout(() => app.quit(), 300);
    return true;
  }
  if (process.env.HEARTH_RENDERER_URL) return false;
  const launcher = path.join(appRoot, "scripts", "launch.mjs");
  const args = [launcher, `--wait-pid=${process.pid}`];
  const opts = { cwd: appRoot, detached: true, stdio: "ignore" as const, windowsHide: true };
  // a real node first (the Windows launcher may update electron.exe itself); Electron as node as a fallback
  const started = (cmd: string, env: NodeJS.ProcessEnv) =>
    new Promise<boolean>((done) => {
      const child = spawn(cmd, args, { ...opts, env });
      child.once("error", () => done(false)).once("spawn", () => done(true));
      child.unref();
    });
  // nobody to open it again: then it stays open
  if (!(await started(process.env.HEARTH_NODE || "node", process.env)) && !(await started(process.execPath, { ...process.env, ELECTRON_RUN_AS_NODE: "1" }))) return false;
  setTimeout(() => app.quit(), 300);
  return true;
});
ipcMain.handle("autostart:get", () => ({ supported: autostartSupported(), on: autostartEnabled() }));
ipcMain.handle("autostart:set", (_e, on: boolean) => {
  try {
    setAutostart(!!on, appRoot);
  } catch (e) {
    console.error("autostart", e);
  }
  return { supported: autostartSupported(), on: autostartEnabled() };
});
ipcMain.on("win", (_e, action: string) => {
  if (!win) return;
  if (action === "minimize") win.minimize();
  else if (action === "maximize") (win.isMaximized() ? win.unmaximize() : win.maximize());
  else if (action === "close") win.close();
  else if (action === "quit") app.quit();
});

setupUiState();
const updater = setupUpdater(() => win);
app.whenReady().then(() => {
  if (!primary) return;
  takeOver();
  void createWindow();
});
app.on("window-all-closed", () => app.quit());

// ---- the window closed while music plays (owner 2026-12-24): only the window goes, Electron with it; Core and its sound stay
let quitting = false;
let staying = false;
type Answer = "stay" | "quit" | "cancel";
let answer: ((a: Answer) => void) | null = null;
ipcMain.on("close:answer", (_e, a: Answer) => answer?.(a));
const ask = async (p: string, method = "GET", body?: object) => {
  const r = await fetch(core!.url + p, { method, headers: { "X-Hearth-Key": core!.key, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(1500) });
  return r.json();
};
let closing = false;
async function closeWindow() {
  if (closing) return;
  closing = true;
  try {
    const st = (await ask("/player/state")) as { playing: boolean; keep: boolean; told: boolean; desk: boolean; tray: boolean };
    if (st.playing && st.keep && st.desk) {
      if (!st.told && win) {
        if (win.isMinimized()) win.restore(); // closed from the taskbar: the question must be seen
        win.focus();
        const a = await new Promise<Answer>((ok) => {
          answer = ok;
          win!.webContents.send("close:ask", { tray: st.tray });
        });
        answer = null;
        if (a === "cancel") return;
        await ask("/settings", "PATCH", { keep_told: true, keep_playing: a === "stay" });
        if (a === "quit") return app.quit();
      }
      await ask("/player/stay", "POST");
      staying = true;
      updater.hold(); // an update would replace the files of the Core that plays
    }
    app.quit();
  } catch (e) {
    console.warn("close:", e);
    app.quit();
  } finally {
    closing = false;
  }
}

let saved = false;
app.on("before-quit", (e) => {
  quitting = true;
  if (staying) return;
  if (core?.queue && !saved) {
    // the queue lives in Core: it saves itself first (on Windows Core is killed, not asked)
    e.preventDefault();
    saved = true;
    void fetch(`${core.url}/player/close?leave=true`, { method: "POST", headers: { "X-Hearth-Key": core.key }, signal: AbortSignal.timeout(2500) })
      .catch(() => {})
      .finally(() => app.quit());
    return;
  }
  core?.stop();
});
// `kill`/Ctrl+C on the dev script must not leave an orphaned Core behind
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => app.quit());
process.on("exit", () => staying || core?.stop());
