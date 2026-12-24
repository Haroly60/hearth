import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron", "mpris-service", "dbus-next", "electron-updater"],
  sourcemap: true,
  logLevel: "warning",
};
await build({ ...common, entryPoints: ["electron/main.ts"], outfile: "dist-electron/main.cjs" });
await build({ ...common, entryPoints: ["electron/preload.ts"], outfile: "dist-electron/preload.cjs" });
// the queue for Core (src/brain/host.ts): one script for QuickJS
await build({ bundle: true, platform: "neutral", mainFields: ["module", "main"], format: "iife", target: "es2022", minify: true, keepNames: true, logLevel: "warning", define: { "process.env.NODE_ENV": '"production"' }, entryPoints: ["src/brain/host.ts"], outfile: "dist-electron/player-host.js" });
