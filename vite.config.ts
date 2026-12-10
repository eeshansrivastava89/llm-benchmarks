import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const isStatic = process.env.VITE_STATIC_MODE === "true";

export default defineConfig({
  root: fileURLToPath(new URL("./ui", import.meta.url)),
  publicDir: isStatic ? false : fileURLToPath(new URL("./public", import.meta.url)),
  base: process.env.VITE_BASE ?? "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./ui/src", import.meta.url)),
    },
  },
  build: {
    outDir: isStatic
      ? (process.env.VITE_STATIC_OUT_DIR ?? fileURLToPath(new URL("./dist-static", import.meta.url)))
      : fileURLToPath(new URL("./ui/dist", import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    port: 4322,
    proxy: {
      "/api": "http://127.0.0.1:4321",
      "/media": "http://127.0.0.1:4321",
      "/preview-html": "http://127.0.0.1:4321",
    },
  },
});
