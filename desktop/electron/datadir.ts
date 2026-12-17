import os from "node:os";
import path from "node:path";

/** Core's data folder (core/hearth/config.py _default_data_dir, scripts/launch.mjs): the same in every way of running
 * Hearth — a git checkout or the installed app — so moving between them changes nothing. */
export function dataDir(): string {
  if (process.env.HEARTH_DATA) return process.env.HEARTH_DATA;
  const home = os.homedir();
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA ?? home, "Hearth");
  return path.join(process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share"), "hearth");
}
