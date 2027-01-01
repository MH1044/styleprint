import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import pkg from "./package.json" with { type: "json" };

const apiTarget = process.env.STYLEPRINT_API_PROXY ?? "http://localhost:3001";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: {
    rollupOptions: {
      // Two pages that share no app code: the server serves only the gate's
      // page, and the files it names, until the sign-in is done.
      input: {
        index: fileURLToPath(new URL("index.html", import.meta.url)),
        gate: fileURLToPath(new URL("gate.html", import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": apiTarget,
    },
  },
});
