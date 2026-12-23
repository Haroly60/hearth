// «Запускать вместе с системой» (owner 2026-12-06). The program starts through its launcher (dependencies,
// UI build), the same way as the Start menu / application menu shortcut:
//   Windows — a shortcut in the Startup folder (shown in Task Manager → Startup apps, can be switched off there);
//   macOS — a login item (System Settings → General → Login Items), the installed app only;
//   Linux — ~/.config/autostart/hearth.desktop (XDG autostart; niri-session starts xdg-desktop-autostart.target).
import { app, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const NAME = "Hearth";

function winLink(): string {
  return path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", `${NAME}.lnk`);
}

function linuxFile(): string {
  const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(cfg, "autostart", "hearth.desktop");
}

function file(): string | null {
  if (process.platform === "win32") return winLink();
  if (process.platform === "linux") return linuxFile();
  return null;
}

const macItem = () => process.platform === "darwin" && app.isPackaged;

export function autostartSupported(): boolean {
  if (macItem()) return true;
  return file() !== null;
}

export function autostartEnabled(): boolean {
  if (macItem()) return app.getLoginItemSettings().openAtLogin;
  const f = file();
  return !!f && fs.existsSync(f);
}

/** node that runs the launcher: the one in PATH (the setup installs it), else Electron itself as node */
function nodePath(): string {
  const exe = process.platform === "win32" ? "node.exe" : "node";
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const p = path.join(dir, exe);
    if (dir && fs.existsSync(p)) return p;
  }
  const local = path.join(os.homedir(), ".local", "bin", exe);
  return fs.existsSync(local) ? local : exe;
}

export function setAutostart(on: boolean, appRoot: string): boolean {
  if (macItem()) {
    app.setLoginItemSettings({ openAtLogin: on });
    return on;
  }
  const f = file();
  if (!f) return false;
  if (!on) {
    fs.rmSync(f, { force: true });
    return false;
  }
  const repo = path.dirname(appRoot);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (app.isPackaged) {
    // the installed app starts itself (the AppImage file on Linux, not its temporary mount)
    if (process.platform === "win32")
      return shell.writeShortcutLink(f, "create", { target: process.execPath, cwd: path.dirname(process.execPath), icon: process.execPath, iconIndex: 0, description: "Hearth — музыкальный плеер" }) && fs.existsSync(f);
    const exec = process.env.APPIMAGE ?? process.execPath;
    fs.writeFileSync(f, ["[Desktop Entry]", "Type=Application", `Name=${NAME}`, "Comment=Музыкальный плеер (автозапуск)", `Exec="${exec}"`, "Icon=hearth", "Terminal=false", "X-GNOME-Autostart-enabled=true", ""].join("\n"));
    return true;
  }
  if (process.platform === "win32") {
    // the Start menu shortcut already knows node.exe and the icon (windows-shortcuts.ps1): copy it
    const menu = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", `${NAME}.lnk`);
    let ok = false;
    if (fs.existsSync(menu)) {
      try {
        ok = shell.writeShortcutLink(f, "create", shell.readShortcutLink(menu));
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      ok = shell.writeShortcutLink(f, "create", {
        target: path.join(process.env.WINDIR || "C:\\Windows", "System32", "wscript.exe"),
        args: `"${path.join(repo, "scripts", "hearth.vbs")}" "${nodePath()}"`,
        cwd: repo,
        icon: path.join(appRoot, "build", "icon.ico"),
        iconIndex: 0,
        description: "Hearth — музыкальный плеер",
      });
    }
    return ok && fs.existsSync(f);
  }
  const icon = path.join(appRoot, "build", "icon.png");
  fs.writeFileSync(
    f,
    [
      "[Desktop Entry]",
      "Type=Application",
      `Name=${NAME}`,
      "Comment=Музыкальный плеер (автозапуск)",
      `Exec="${nodePath()}" "${path.join(appRoot, "scripts", "launch.mjs")}"`,
      `Path=${repo}`,
      `Icon=${icon}`,
      "Terminal=false",
      "X-GNOME-Autostart-enabled=true",
      "",
    ].join("\n"),
  );
  return true;
}
