import { app, BrowserWindow, dialog, ipcMain, screen, session, shell } from "electron";
import fs from "node:fs";
import path from "node:path";

import { type CoreHandle, startCore } from "./core";
import { type NowPlaying, setupMpris } from "./mpris";
import { collectSources, type ThemeSource, watchTheme } from "./theme";

// Wayland-native on niri; X11 fallback elsewhere.
app.commandLine.appendSwitch("ozone-platform-hint", "auto");
app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations");
// Web Audio keeps playing when the window is hidden/occluded.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.setName("Hearth");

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
}
const stateFile = () => path.join(app.getPath("userData"), "window-state.json");

function loadWinState(): WinState {
  const def = { width: 1400, height: 880, maximized: false };
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), "utf8")) as WinState;
    if (!(s.width >= 900 && s.height >= 560)) return def;
    // the monitor it was on may be gone: only keep the position if it is still on some display
    if (s.x !== undefined && s.y !== undefined) {
      const visible = screen.getAllDisplays().some((d) => {
        const b = d.workArea;
        return s.x! + 100 > b.x && s.x! < b.x + b.width - 100 && s.y! >= b.y - 10 && s.y! < b.y + b.height - 100;
      });
      if (!visible) delete s.x, delete s.y;
    }
    return s;
  } catch {
    return def;
  }
}

function trackWinState(w: BrowserWindow) {
  let t: NodeJS.Timeout | null = null;
  const save = () => {
    if (w.isDestroyed() || w.isMinimized()) return;
    const b = w.getNormalBounds();
    const s: WinState = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: w.isMaximized() };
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
    backgroundColor: "#0e0e10",
    // niri draws borders itself; avoid client-side decorations on Linux.
    frame: !isLinux,
    titleBarStyle: isLinux ? undefined : "hidden",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(appRoot, "dist-electron/preload.cjs"),
      additionalArguments: [`--hearth-core=${core.url}`],
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  win.once("ready-to-show", () => {
    if (ws.maximized) win?.maximize();
    win?.show();
  });
  trackWinState(win);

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
            "default-src 'self'; img-src 'self' data: blob: http://127.0.0.1:* https://*.dzcdn.net; media-src 'self' blob: http://127.0.0.1:*; " +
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

const mpris = setupMpris(() => win, () => app.quit());
ipcMain.on("mpris:update", (_e, np: NowPlaying) => mpris.update(np));
ipcMain.handle("shell:showInFolder", (_e, p: string) => shell.showItemInFolder(p));
ipcMain.handle("dialog:pickFolder", async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.on("win", (_e, action: string) => {
  if (!win) return;
  if (action === "minimize") win.minimize();
  else if (action === "maximize") (win.isMaximized() ? win.unmaximize() : win.maximize());
  else if (action === "close") win.close();
});

app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => core?.stop());
// `kill`/Ctrl+C on the dev script must not leave an orphaned Core behind
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => app.quit());
process.on("exit", () => core?.stop());
