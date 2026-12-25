// The installed app takes over from a git checkout (owner 2026-12-18): the menu entry, the shortcuts and the
// autostart of the old way of running pointed at scripts/launch.mjs — left so, both would start (the single-instance
// lock would just focus one, but whichever started first would win, maybe the old one). On every start of the
// installed app they are pointed at it; the AppImage may have been moved since. The checkout itself is not touched:
// it stays as a way back. Data and settings need no moving: the same data folder and the same profile (app name).
import { app, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function rewriteLinux(file: string, exec: string, create: boolean) {
  const has = fs.existsSync(file);
  if (!has && !create) return;
  const old = has ? fs.readFileSync(file, "utf8") : "";
  if (has && !/launch\.mjs|Hearth.*\.AppImage|hearth/i.test(old)) return; // someone else's file
  const icon = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "icons", "hearth.png");
  const body = [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Hearth",
    "GenericName=Музыкальный плеер",
    "Comment=Твоя музыка, поиск оригиналов, «Поток»",
    `Exec="${exec}" %U`,
    `Icon=${icon}`,
    "Terminal=false",
    "Categories=AudioVideo;Audio;Player;Music;",
    "Keywords=music;player;audio;музыка;плеер;",
    "StartupWMClass=hearth",
    ...(old.includes("X-GNOME-Autostart") ? ["X-GNOME-Autostart-enabled=true"] : []),
    "",
  ].join("\n");
  if (old === body) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

function linuxIcon() {
  const dst = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "icons", "hearth.png");
  const src = path.join(process.resourcesPath, "icon.png");
  try {
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  } catch {
    /* an icon is not worth failing over */
  }
}

export function takeOver() {
  if (!app.isPackaged) return;
  // tried on other data (scripts/*check.mjs): the menu entry of the real one is not its business. It pointed at a test build that was
  // deleted then, and Hearth did not start from the menu (2026-12-25)
  if (process.env.HEARTH_DATA) return;
  try {
    if (process.platform === "linux") {
      const exec = process.env.APPIMAGE; // the AppImage itself, not its temporary mount
      if (!exec) return;
      linuxIcon();
      const share = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
      const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
      rewriteLinux(path.join(share, "applications", "hearth.desktop"), exec, true); // in the menu
      rewriteLinux(path.join(cfg, "autostart", "hearth.desktop"), exec, false); // autostart only if it was on
    } else if (process.platform === "win32") {
      // the installer makes its own Start menu / desktop shortcuts (same names: they replace the old ones);
      // the autostart shortcut of the old way still starts scripts/hearth.vbs
      const startup = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Hearth.lnk");
      if (fs.existsSync(startup)) {
        const cur = shell.readShortcutLink(startup);
        if (cur.target.toLowerCase() !== process.execPath.toLowerCase())
          shell.writeShortcutLink(startup, "replace", { target: process.execPath, cwd: path.dirname(process.execPath), icon: process.execPath, iconIndex: 0, description: "Hearth — музыкальный плеер" });
      }
    }
  } catch {
    /* never in the way of starting */
  }
}
