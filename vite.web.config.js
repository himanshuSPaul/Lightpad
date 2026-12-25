// Builds Lightpad as a web page (npm run build:web -> dist-web/). The desktop app's Tauri calls are
// swapped for the browser versions in web/.
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const web = (f) => fileURLToPath(new URL(`./web/${f}`, import.meta.url));

export default defineConfig({
  base: "./",
  clearScreen: false,
  server: { port: 1421, strictPort: true },
  resolve: {
    alias: {
      "@tauri-apps/api/core": web("core.js"),
      "@tauri-apps/api/event": web("event.js"),
      "@tauri-apps/api/window": web("window.js"),
      "@tauri-apps/api/webview": web("webview.js"),
      "@tauri-apps/plugin-dialog": web("dialog.js"),
    },
  },
  build: { target: "es2021", outDir: "dist-web", chunkSizeWarningLimit: 1500 },
});
