import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";

const coreArg = process.argv.find((a) => a.startsWith("--hearth-core="));
const lookArg = process.argv.find((a) => a.startsWith("--hearth-look="));
const packedArg = process.argv.find((a) => a.startsWith("--hearth-packaged="));

contextBridge.exposeInMainWorld("hearth", {
  coreUrl: coreArg ? coreArg.slice("--hearth-core=".length) : "http://127.0.0.1:47800",
  platform: process.platform,
  /** HEARTH_LOOK=base: the check scripts (an empty profile) start with the full interface */
  look: lookArg?.slice("--hearth-look=".length),
  queue: process.argv.includes("--hearth-queue=core") ? "core" : undefined,
  /** the installed app's version; null in a git checkout (updated by git pull there) */
  packaged: packedArg ? packedArg.slice("--hearth-packaged=".length) : null,
  showInFolder: (p: string) => ipcRenderer.invoke("shell:showInFolder", p),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("dialog:pickFolder"),
  /** «Поделиться»: where to put the file / which one to open */
  saveShare: (name: string): Promise<string | null> => ipcRenderer.invoke("dialog:saveShare", name),
  openShare: (): Promise<string | null> => ipcRenderer.invoke("dialog:openShare"),
  pathOf: (f: File): string => webUtils.getPathForFile(f),
  nowPlaying: (np: unknown) => ipcRenderer.send("mpris:update", np),
  /** Windows / macOS: the window was minimised or hidden (false), or is back (true) */
  onShown: (cb: (shown: boolean) => void) => {
    const h = (_: unknown, v: boolean) => cb(v);
    ipcRenderer.on("win:shown", h);
    return () => ipcRenderer.removeListener("win:shown", h);
  },
  onPlayerCmd: (cb: (cmd: { type: string; value?: unknown }) => void) => {
    const h = (_: unknown, cmd: { type: string; value?: unknown }) => cb(cmd);
    ipcRenderer.on("player:cmd", h);
    return () => ipcRenderer.removeListener("player:cmd", h);
  },
  theme: {
    get: () => ipcRenderer.invoke("theme:get"),
    onUpdate: (cb: (sources: unknown) => void) => {
      const h = (_: unknown, s: unknown) => cb(s);
      ipcRenderer.on("theme:update", h);
      return () => ipcRenderer.removeListener("theme:update", h);
    },
  },
  /** Interface scale: Chromium's own zoom (no re-render by hand, no memory cost). */
  zoom: {
    set: (f: number) => {
      webFrame.setZoomFactor(f);
      ipcRenderer.send("ui:scale", f);
    },
    onKey: (cb: (dir: number) => void) => {
      const h = (_: unknown, d: number) => cb(d);
      ipcRenderer.on("ui:zoom", h);
      return () => ipcRenderer.removeListener("ui:zoom", h);
    },
  },
  /** quit and start again through the launcher (dependencies + UI build); false = dev, restart by hand */
  restart: (): Promise<boolean> => ipcRenderer.invoke("app:restart"),
  /** «Запускать вместе с системой»: Startup folder shortcut (Windows) / XDG autostart entry (Linux) */
  autostart: {
    get: (): Promise<{ supported: boolean; on: boolean }> => ipcRenderer.invoke("autostart:get"),
    set: (on: boolean): Promise<{ supported: boolean; on: boolean }> => ipcRenderer.invoke("autostart:set", on),
  },
  /** the interface's settings mirrored to <data>/ui-state.json (electron/uistate.ts) */
  uiState: {
    save: (json: string) => ipcRenderer.send("uistate:save", json),
    load: (): string | null => ipcRenderer.sendSync("uistate:load"),
  },
  /** updates of the installed app (electron/updater.ts); `packaged: false` in a git checkout */
  updates: {
    get: () => ipcRenderer.invoke("update:get"),
    check: (experimental?: boolean) => ipcRenderer.invoke("update:check", experimental),
    experimental: () => ipcRenderer.invoke("update:experimental"),
    stable: () => ipcRenderer.invoke("update:stable"),
    download: () => ipcRenderer.invoke("update:download"),
    install: () => ipcRenderer.invoke("update:install"),
    prefs: (p: { channel?: "stable" | "early"; auto?: boolean }) => ipcRenderer.invoke("update:prefs", p),
    onState: (cb: (s: unknown) => void) => {
      const h = (_: unknown, s: unknown) => cb(s);
      ipcRenderer.on("update:state", h);
      return () => ipcRenderer.removeListener("update:state", h);
    },
  },
  win: {
    minimize: () => ipcRenderer.send("win", "minimize"),
    maximize: () => ipcRenderer.send("win", "maximize"),
    close: () => ipcRenderer.send("win", "close"),
    quit: () => ipcRenderer.send("win", "quit"),
    /** closed for the first time while music plays: what is to happen */
    onCloseAsk: (cb: (o: { tray: boolean }) => void) => {
      const h = (_: unknown, o: { tray: boolean }) => cb(o);
      ipcRenderer.on("close:ask", h);
      return () => ipcRenderer.removeListener("close:ask", h);
    },
    closeAnswer: (a: "stay" | "quit" | "cancel") => ipcRenderer.send("close:answer", a),
  },
});
