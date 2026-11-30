// `npm run dev`: vite dev server for the renderer + electron (which starts Core as a sidecar).
import { spawn } from "node:child_process";
import { createServer } from "vite";

await import("./build-main.mjs");
const server = await createServer({ configFile: "vite.config.ts" });
await server.listen();
const url = `http://localhost:${server.config.server.port}`;
console.log(`[dev] renderer at ${url}`);

const electronBin = (await import("electron")).default;

// Ubuntu 24.04+: AppArmor blocks user namespaces, so Chromium needs a root-owned setuid chrome-sandbox.
if (process.platform === "linux") {
  const { statSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const helper = join(dirname(electronBin), "chrome-sandbox");
  try {
    const st = statSync(helper);
    const { existsSync } = await import("node:fs");
    if ((st.uid !== 0 || (st.mode & 0o4000) === 0) && !existsSync("/etc/apparmor.d/hearth-electron")) {
      console.error(`[dev] Chromium sandbox is blocked by AppArmor. Run once:  make apparmor`);
    }
  } catch {
    /* helper missing: electron falls back to namespace sandbox */
  }
}
// HEARTH_DEBUG_PORT=9222 exposes Chrome DevTools Protocol on 127.0.0.1 for automated UI checks.
const extra = process.env.HEARTH_DEBUG_PORT ? [`--remote-debugging-port=${process.env.HEARTH_DEBUG_PORT}`] : [];
const child = spawn(electronBin, [".", ...extra], {
  stdio: "inherit",
  env: { ...process.env, HEARTH_RENDERER_URL: url, ELECTRON_OZONE_PLATFORM_HINT: "auto" },
});
child.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill("SIGTERM"));
