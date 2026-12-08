import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";

const coreArg = process.argv.find((a) => a.startsWith("--hearth-core="));

contextBridge.exposeInMainWorld("hearth", {
  coreUrl: coreArg ? coreArg.slice("--hearth-core=".length) : "http://127.0.0.1:47800",
  platform: process.platform,
  showInFolder: (p: string) => ipcRenderer.invoke("shell:showInFolder", p),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("dialog:pickFolder"),
  /** «Поделиться»: where to put the file / which one to open */
  saveShare: (name: string): Promise<string | null> => ipcRenderer.invoke("dialog:saveShare", name),
  openShare: (): Promise<string | null> => ipcRenderer.invoke("dialog:openShare"),
  pathOf: (f: File): string => webUtils.getPathForFile(f),
  nowPlaying: (np: unknown) => ipcRenderer.send("mpris:update", np),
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
  win: {
    minimize: () => ipcRenderer.send("win", "minimize"),
    maximize: () => ipcRenderer.send("win", "maximize"),
    close: () => ipcRenderer.send("win", "close"),
  },
});
