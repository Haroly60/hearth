// «Автообновление» (owner 2026-12-06): Настройки → «Программа». The same `git pull` as «Обновить» in «Проверить»,
// done by itself: 30 s after start and then every 3 h. Found at start (nothing playing yet) → restart right away;
// found later → the update is pulled and applies at the next start (no restart in the middle of music).
// Skipped when the program folder has local changes or commits of its own (a developer's checkout).
import { useEffect } from "react";
import { create } from "zustand";

import { api } from "./api";
import { usePlayer } from "../player/store";

const KEY = "hearth.autoupdate.v1";
const FIRST_MS = 30_000;
const EVERY_MS = 3 * 3600_000;

interface AutoUpdate {
  on: boolean;
  setOn(v: boolean): void;
  /** pulled, waiting for a restart: what changed */
  pending: number;
  /** last automatic check (ms) and its error, for the Settings line */
  checkedAt: number | null;
  error: string | null;
}

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as { on?: boolean };
  } catch {
    return {};
  }
})();

export const useAutoUpdate = create<AutoUpdate>((set) => ({
  on: saved.on ?? false,
  setOn: (on) => {
    set({ on });
    try {
      localStorage.setItem(KEY, JSON.stringify({ on }));
    } catch {
      /* ignore */
    }
  },
  pending: 0,
  checkedAt: null,
  error: null,
}));

let startedAt = Date.now();
let busy = false;

async function tick() {
  if (window.hearth?.packaged) return; // the installed app updates itself (electron/updater.ts), not by git pull
  const st = useAutoUpdate.getState();
  if (!st.on || busy || st.pending) return;
  busy = true;
  try {
    const c = await api.updateCheck();
    useAutoUpdate.setState({ checkedAt: Date.now(), error: null });
    if (!c.behind || c.ahead || c.dirty.length) return;
    const r = await api.updateApply();
    if (!r.updated) return;
    useAutoUpdate.setState({ pending: c.behind });
    // right after start, before any music: restart now (the launcher installs deps and builds the UI)
    const early = Date.now() - startedAt < FIRST_MS + 60_000 && !usePlayer.getState().playing;
    if (early) await window.hearth?.restart?.();
  } catch (e) {
    useAutoUpdate.setState({ checkedAt: Date.now(), error: String((e as Error).message).slice(0, 200) });
  } finally {
    busy = false;
  }
}

/** mounted once in App */
export function useAutoUpdater() {
  const on = useAutoUpdate((s) => s.on);
  useEffect(() => {
    if (!on) return;
    startedAt = Math.min(startedAt, Date.now());
    const first = setTimeout(() => void tick(), FIRST_MS);
    const every = setInterval(() => void tick(), EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [on]);
}
