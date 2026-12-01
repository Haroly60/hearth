import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  // explicit IPv4: on Windows "localhost" may bind to ::1 only while Electron dials 127.0.0.1.
  // Port is not strict (5173 can sit in a Hyper-V/WSL reserved range); dev.mjs passes the real URL on.
  server: { host: "127.0.0.1", port: 5173, strictPort: false },
  build: { outDir: "dist", target: "chrome130" },
  // material-color-utilities ships extensionless ESM imports; let vite resolve them in tests too
  test: { server: { deps: { inline: ["@material/material-color-utilities"] } } },
});
