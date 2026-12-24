// Updates of the installed app (electron/updater.ts): the state the main process reports.
import { useEffect, useState } from "react";

export interface UpdateState {
  packaged: boolean;
  version: string;
  channel: "stable" | "early";
  auto: boolean;
  status: "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "error";
  latest: string | null;
  percent: number | null;
  notes: string | null;
  error: string | null;
  checkedAt: number | null;
  /** macOS: the new version is downloaded and installed by hand */
  manual?: boolean;
  experimental?: { version: string; notes: string } | null;
  onExperimental?: boolean;
}

export const packaged = (): boolean => !!window.hearth?.packaged;

export function useUpdates(): UpdateState | null {
  const [st, setSt] = useState<UpdateState | null>(null);
  useEffect(() => {
    const u = window.hearth?.updates;
    if (!u) return;
    void u.get().then(setSt);
    return u.onState((s) => setSt({ ...s }));
  }, []);
  return st;
}
