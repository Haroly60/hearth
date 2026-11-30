// System colour sources (SPEC §7.5). Main process reads them, watches the files and pushes updates;
// the renderer turns 1-3 base colours into a full scheme (HCT) and decides which source wins.
import { parseCompat } from "@bgotink/kdl/v1-compat";
import type { Document, Node } from "@bgotink/kdl";
import chokidar, { type FSWatcher } from "chokidar";
import { nativeTheme, systemPreferences } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ThemeSource {
  id: "niri" | "wal" | "wallust" | "matugen" | "windows";
  label: string;
  accent: string; // any CSS colour string
  accent2?: string;
  neutral?: string; // a dark/light surface hint (niri inactive-color, palette background)
  dark: boolean | null; // null = unknown, renderer infers from neutral
  mtimeMs: number;
  files: string[];
}

const home = os.homedir();
const xdgConfig = process.env.XDG_CONFIG_HOME ?? path.join(home, ".config");
const xdgCache = process.env.XDG_CACHE_HOME ?? path.join(home, ".cache");

function mtime(p: string): number {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

// ---- niri --------------------------------------------------------------------------------------
interface NiriColors {
  ring: { active?: string; inactive?: string; gradient?: [string, string]; off?: boolean };
  border: { active?: string; inactive?: string; gradient?: [string, string]; off?: boolean };
}

function readKdl(file: string): Document | null {
  try {
    return parseCompat(fs.readFileSync(file, "utf8"));
  } catch (e) {
    console.warn(`[theme] cannot parse ${file}:`, (e as Error).message);
    return null;
  }
}

function applyDecoration(target: NiriColors["ring"], node: Node) {
  let sawGradient = false;
  let sawColor = false;
  for (const c of node.children?.nodes ?? []) {
    const name = c.getName();
    if (name === "off") target.off = true;
    else if (name === "on") target.off = false;
    else if (name === "active-color") {
      target.active = String(c.getArgument(0));
      sawColor = true;
    }
    else if (name === "inactive-color") target.inactive = String(c.getArgument(0));
    else if (name === "active-gradient") {
      const from = c.getProperty("from");
      const to = c.getProperty("to");
      if (from && to) {
        target.gradient = [String(from), String(to)];
        sawGradient = true;
      }
    }
  }
  // within one block a gradient beats a plain colour; a later block's plain colour replaces an older gradient
  if (sawColor && !sawGradient) target.gradient = undefined;
}

/** Walk config.kdl in niri order, expanding `include` in place; later values win. */
function walkNiri(file: string, acc: NiriColors, files: string[], depth = 0) {
  if (depth > 8 || files.includes(file)) return;
  files.push(file);
  const doc = readKdl(file);
  if (!doc) return;
  for (const n of doc.nodes) {
    const name = n.getName();
    if (name === "include") {
      const rel = String(n.getArgument(0) ?? "");
      if (rel) walkNiri(path.resolve(path.dirname(file), rel.replace(/^~(?=\/)/, home)), acc, files, depth + 1);
    } else if (name === "layout") {
      for (const c of n.children?.nodes ?? []) {
        if (c.getName() === "focus-ring") applyDecoration(acc.ring, c);
        else if (c.getName() === "border") applyDecoration(acc.border, c);
      }
    }
  }
}

function niriSource(): ThemeSource | null {
  const cfg = process.env.NIRI_CONFIG ?? path.join(xdgConfig, "niri", "config.kdl");
  if (!fs.existsSync(cfg)) return null;
  const acc: NiriColors = { ring: {}, border: {} };
  const files: string[] = [];
  walkNiri(cfg, acc, files);
  const deco = !acc.ring.off && (acc.ring.active || acc.ring.gradient) ? acc.ring : acc.border;
  const accent = deco.gradient?.[0] ?? deco.active;
  if (!accent) return null;
  return {
    id: "niri",
    label: "niri",
    accent,
    accent2: deco.gradient?.[1],
    neutral: deco.inactive,
    dark: null,
    mtimeMs: Math.max(...files.map(mtime)),
    files,
  };
}

// ---- palette files (pywal / wallust / matugen-style JSON incl. DankMaterialShell) ---------------
function walLike(file: string, id: "wal" | "wallust", label: string): ThemeSource | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    const colors: string[] = Object.values(j.colors ?? {}).map(String);
    if (!colors.length) return null;
    // most saturated of color1..color6 is the usual accent
    const sat = (hex: string) => {
      const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
      const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      return mx === 0 ? 0 : (mx - mn) / mx;
    };
    const accent = colors.slice(1, 7).sort((a, b) => sat(b) - sat(a))[0] ?? colors[4];
    return { id, label, accent, neutral: j.special?.background ?? colors[0], dark: null, mtimeMs: mtime(file), files: [file] };
  } catch {
    return null;
  }
}

function materialJson(file: string, label: string): ThemeSource | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    const mode: "dark" | "light" = j.mode === "light" ? "light" : "dark";
    const c = j.colors?.[mode] ?? j.colors?.dark ?? j.colors;
    const pick = (k: string) => (typeof c?.[k] === "string" ? c[k] : (c?.[k]?.default ?? c?.[k]?.color));
    const accent = pick("primary");
    if (!accent) return null;
    return {
      id: "matugen",
      label,
      accent,
      accent2: pick("secondary"),
      neutral: pick("surface") ?? pick("background"),
      dark: mode === "dark",
      mtimeMs: mtime(file),
      files: [file],
    };
  } catch {
    return null;
  }
}

const PALETTE_FILES: { file: string; read: (f: string) => ThemeSource | null }[] = [
  { file: path.join(xdgCache, "wal", "colors.json"), read: (f) => walLike(f, "wal", "pywal") },
  { file: path.join(xdgCache, "wallust", "colors.json"), read: (f) => walLike(f, "wallust", "wallust") },
  { file: path.join(xdgCache, "matugen", "colors.json"), read: (f) => materialJson(f, "matugen") },
  { file: path.join(xdgCache, "DankMaterialShell", "dms-colors.json"), read: (f) => materialJson(f, "DankMaterialShell (matugen)") },
];

function windowsSource(): ThemeSource | null {
  if (process.platform !== "win32") return null;
  const a = systemPreferences.getAccentColor(); // RRGGBBAA
  return { id: "windows", label: "Windows", accent: `#${a.slice(0, 6)}`, dark: nativeTheme.shouldUseDarkColors, mtimeMs: Date.now(), files: [] };
}

export function collectSources(): ThemeSource[] {
  const out: ThemeSource[] = [];
  const w = windowsSource();
  if (w) out.push(w);
  if (process.platform === "linux") {
    const n = niriSource();
    if (n) out.push(n);
    for (const p of PALETTE_FILES) if (fs.existsSync(p.file)) {
      const s = p.read(p.file);
      if (s) out.push(s);
    }
  }
  return out;
}

/** Watches every file that contributes colours (including niri includes); calls back on change. */
export function watchTheme(onChange: (sources: ThemeSource[]) => void): () => void {
  let watcher: FSWatcher | null = null;
  let timer: NodeJS.Timeout | null = null;
  let last = "";
  const rewatch = (files: string[]) => {
    void watcher?.close();
    // watch the directories too: theme tools often replace files atomically (write + rename)
    const targets = [...new Set([...files, ...files.map((f) => path.dirname(f))])];
    watcher = chokidar.watch(targets, { ignoreInitial: true, depth: 0, awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 40 } });
    watcher.on("all", (_ev, p) => {
      if (!/\.(kdl|json)$/.test(p)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(emit, 120);
    });
  };
  const emit = () => {
    const sources = collectSources();
    const files = [...sources.flatMap((s) => s.files), ...PALETTE_FILES.map((p) => p.file)];
    const key = JSON.stringify(sources.map((s) => [s.id, s.accent, s.accent2, s.neutral, s.dark]));
    if (key !== last) {
      last = key;
      onChange(sources);
    }
    rewatch(files.filter((f) => fs.existsSync(path.dirname(f))));
  };
  emit();
  const onWin = () => emit();
  if (process.platform === "win32") {
    systemPreferences.on("accent-color-changed", onWin);
    nativeTheme.on("updated", onWin);
  }
  return () => {
    void watcher?.close();
    if (process.platform === "win32") {
      systemPreferences.off("accent-color-changed", onWin);
      nativeTheme.off("updated", onWin);
    }
  };
}
