// The interface's own settings (layout, looks, queue, «Поток», play events not yet sent…) live in the window's
// localStorage, inside Electron's profile. They are mirrored to <data>/ui-state.json, so they survive what the
// profile may not: the move to the installed app (owner 2026-12-18: «чтоб точно ни у кого ничего не потерялось»),
// a profile reset. The window takes them back only when its own storage is empty.
import { ipcMain } from "electron";
import fs from "node:fs";
import path from "node:path";

import { dataDir } from "./datadir";

const file = () => path.join(dataDir(), "ui-state.json");

export function setupUiState() {
  ipcMain.on("uistate:save", (_e, json: string) => {
    try {
      const f = file();
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f + ".tmp", json, "utf8");
      fs.renameSync(f + ".tmp", f);
    } catch {
      /* the next save tries again */
    }
  });
  ipcMain.on("uistate:load", (e) => {
    try {
      e.returnValue = fs.readFileSync(file(), "utf8");
    } catch {
      e.returnValue = null;
    }
  });
}
