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
    if (st.uid !== 0 || (st.mode & 0o4000) === 0) {
      console.error(`[dev] chrome-sandbox is not setuid root. Run once:  make fix-sandbox`);
    }
  } catch {
    /* helper missing: electron falls back to namespace sandbox */
  }
}
const child = spawn(electronBin, ["."], {
  stdio: "inherit",
  env: { ...process.env, HEARTH_RENDERER_URL: url, ELECTRON_OZONE_PLATFORM_HINT: "auto" },
});
child.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
