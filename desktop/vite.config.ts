import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  server: { port: 5173, strictPort: true },
  build: { outDir: "dist", target: "chrome130" },
  // material-color-utilities ships extensionless ESM imports; let vite resolve them in tests too
  test: { server: { deps: { inline: ["@material/material-color-utilities"] } } },
});
