// Updates of the installed app (electron-updater, GitHub Releases of Haroly60/hearth). Two branches:
//   «Стабильная» — releases;  «Ранний доступ» — pre-releases too (for testing).
// Never downgrades: Core migrates the database forward on start, an older Core must not open it. Leaving «Ранний
// доступ» therefore keeps the current version until a stable one overtakes it.
// macOS: the app is not signed with Apple's paid certificate, and the system refuses to replace such an app by itself. There
// a new version is only announced; «Скачать» opens its page (`manual`).
import { app, BrowserWindow, ipcMain, net, shell } from "electron";
import fs from "node:fs";
import path from "node:path";

import { type Experimental, isExperimental, pickExperimental, type Release } from "./experimental";

type Channel = "stable" | "early";
interface Prefs {
  channel: Channel;
  auto: boolean;
}
export interface UpdateState {
  packaged: boolean;
  version: string;
  channel: Channel;
  auto: boolean;
  status: "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "error";
  latest: string | null;
  percent: number | null;
  notes: string | null;
  error: string | null;
  checkedAt: number | null;
  /** a new version is downloaded and installed by hand (macOS) */
  manual: boolean;
  /** found by «Проверить обновления» of a beta tester: offered by its own button */
  experimental: Experimental | null;
  /** the installed version is one of those */
  onExperimental: boolean;
}

const MANUAL = process.platform === "darwin";
const prefsFile = () => path.join(app.getPath("userData"), "updates.json");
function readPrefs(): Prefs {
  try {
    const p = JSON.parse(fs.readFileSync(prefsFile(), "utf8"));
    return { channel: p.channel === "early" ? "early" : "stable", auto: p.auto !== false };
  } catch {
    // a version number with «-» is a pre-release: whoever installed one is on «Ранний доступ»
    return { channel: app.getVersion().includes("-") && !isExperimental(app.getVersion()) ? "early" : "stable", auto: true };
  }
}

const FIRST_MS = 20_000;
const EVERY_MS = 4 * 3600_000;

export function setupUpdater(win: () => BrowserWindow | null) {
  const prefs = readPrefs();
  const st: UpdateState = {
    packaged: app.isPackaged, version: app.getVersion(), channel: prefs.channel, auto: prefs.auto,
    status: "idle", latest: null, percent: null, notes: null, error: null, checkedAt: null, manual: MANUAL,
    experimental: null, onExperimental: isExperimental(app.getVersion()),
  };
  const send = () => win()?.webContents.send("update:state", st);
  const set = (p: Partial<UpdateState>) => {
    Object.assign(st, p);
    send();
  };
  ipcMain.handle("update:get", () => st);
  if (!app.isPackaged) {
    // a git checkout: updated by `git pull` (Настройки → Программа), this module only says so
    return { hold() {} };
  }
  // loaded only in the installed app
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { autoUpdater } = require("electron-updater") as typeof import("electron-updater");
  autoUpdater.autoDownload = st.auto && !MANUAL;
  autoUpdater.autoInstallOnAppQuit = !MANUAL;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = st.channel === "early";
  autoUpdater.on("checking-for-update", () => set({ status: "checking", error: null }));
  autoUpdater.on("update-not-available", () => set({ status: "none", checkedAt: Date.now() }));
  autoUpdater.on("update-available", (i) =>
    set({ status: st.auto && !MANUAL ? "downloading" : "available", latest: i.version, checkedAt: Date.now(), percent: 0,
          notes: typeof i.releaseNotes === "string" ? i.releaseNotes.replace(/<[^>]+>/g, "").slice(0, 2000) : null }),
  );
  autoUpdater.on("download-progress", (p) => set({ status: "downloading", percent: Math.round(p.percent) }));
  autoUpdater.on("update-downloaded", (i) => set({ status: "ready", latest: i.version, percent: 100 }));
  autoUpdater.on("error", (e) => {
    const msg = String(e?.message ?? e);
    // no release on GitHub yet (or none for this branch): nothing to update to, not a failure
    if (/Unable to find latest version|No published versions|HttpError: 404|latest.*\.yml/i.test(msg)) return set({ status: "none", checkedAt: Date.now() });
    const offline = /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ERR_INTERNET_DISCONNECTED|net::/i.test(msg);
    set({ status: "error", error: offline ? "нет связи с GitHub" : msg.split("\n")[0].slice(0, 300), checkedAt: Date.now() });
  });

  const GITHUB = { provider: "github" as const, owner: "Haroly60", repo: "hearth" };
  let trying = false; // an experimental version (or the way back) is on its way: the usual checks must not take its place
  const check = () => (trying ? Promise.resolve(null) : autoUpdater.checkForUpdates().catch(() => {}));
  const lookForExperimental = async () => {
    try {
      const res = await net.fetch(`https://api.github.com/repos/${GITHUB.owner}/${GITHUB.repo}/releases?per_page=30`, { headers: { accept: "application/vnd.github+json" } });
      if (res.ok) set({ experimental: pickExperimental((await res.json()) as Release[], app.getVersion(), process.platform) });
    } catch {
      /* the usual check says what is wrong with the network */
    }
  };
  /** by hand, whatever «Скачивать обновления сами» says; then «Перезапустить и обновить» as for any other */
  const get = async (feed: Parameters<typeof autoUpdater.setFeedURL>[0], down: boolean) => {
    trying = true;
    autoUpdater.setFeedURL(feed);
    autoUpdater.allowDowngrade = down;
    autoUpdater.allowPrerelease = !down;
    autoUpdater.autoDownload = false;
    try {
      const r = await autoUpdater.checkForUpdates();
      if (r?.isUpdateAvailable) {
        set({ status: "downloading", percent: 0 });
        await autoUpdater.downloadUpdate();
        return;
      }
    } catch {
      /* «error» has said it */
    }
    usual();
  };
  const usual = () => {
    trying = false;
    autoUpdater.setFeedURL(GITHUB);
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = st.channel === "early" && !st.onExperimental;
    autoUpdater.autoDownload = st.auto && !MANUAL;
  };
  autoUpdater.allowPrerelease = st.channel === "early" && !st.onExperimental;
  ipcMain.handle("update:experimental", async () => {
    const v = st.experimental?.version;
    if (!v || trying) return st;
    const at = `https://github.com/${GITHUB.owner}/${GITHUB.repo}/releases`;
    if (MANUAL) await shell.openExternal(`${at}/tag/v${v}`);
    else await get({ provider: "generic", url: `${at}/download/v${v}`, channel: "experimental" }, false);
    return st;
  });
  ipcMain.handle("update:stable", async () => {
    if (!st.onExperimental || trying) return st;
    if (MANUAL) await shell.openExternal(`https://github.com/${GITHUB.owner}/${GITHUB.repo}/releases/latest`);
    else await get(GITHUB, true);
    return st;
  });
  const save = () => fs.writeFileSync(prefsFile(), JSON.stringify({ channel: st.channel, auto: st.auto }));
  ipcMain.handle("update:check", async (_e, experimental?: boolean) => {
    await Promise.all([check(), experimental ? lookForExperimental() : set({ experimental: null })]);
    return st;
  });
  ipcMain.handle("update:download", async () => {
    if (MANUAL) {
      await shell.openExternal(`https://github.com/Haroly60/hearth/releases/tag/v${st.latest}`);
      return st;
    }
    set({ status: "downloading", percent: 0 });
    await autoUpdater.downloadUpdate().catch(() => {});
    return st;
  });
  // the downloaded version is installed and the app starts again
  ipcMain.handle("update:install", () => setImmediate(() => autoUpdater.quitAndInstall(false, true)));
  ipcMain.handle("update:prefs", async (_e, p: Partial<Prefs>) => {
    if (p.channel) st.channel = p.channel === "early" ? "early" : "stable";
    if (typeof p.auto === "boolean") st.auto = p.auto;
    if (!trying) usual();
    save();
    send();
    await check();
    return st;
  });
  setTimeout(check, FIRST_MS);
  setInterval(() => st.auto && check(), EVERY_MS);
  return {
    /** the app quits and Core stays: what is downloaded waits for the next real end */
    hold() {
      autoUpdater.autoInstallOnAppQuit = false;
    },
  };
}
