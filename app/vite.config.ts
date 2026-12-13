import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// fiber-js needs SharedArrayBuffer, so every page must be cross-origin isolated.
// The same headers are set by nginx in production (infra/nginx).
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const SERVER = process.env.GBAM_SERVER ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: "127.0.0.1",
    headers: isolation,
    // The host console imports question sets from ../content.
    fs: { allow: [resolve(import.meta.dirname, "..")] },
    proxy: {
      "/api": SERVER,
      "/ws": { target: SERVER.replace(/^http/, "ws"), ws: true },
    },
  },
  preview: { port: 4173, host: "127.0.0.1", headers: isolation },
  // fiber-js is a 16 MB pre-bundled ESM file with inlined workers; skip re-bundling it.
  optimizeDeps: { exclude: ["@nervosnetwork/fiber-js"] },
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        spike: resolve(import.meta.dirname, "spike.html"),
      },
    },
  },
});
