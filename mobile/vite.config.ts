import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

// RepoOS mobile hub — the native shell around the RepoOS web UI.
// This is a *separate* app from src/ui-app (which is the hosted RepoOS PWA).
// Built with Capacitor: the same `www/` output runs in the shared web dev
// server (for browser testing of the picker) and inside the iOS/Android shell.
const appRoot = fileURLToPath(new URL(".", import.meta.url));
const buildTime = new Date().toISOString();
let buildCommit = "Unknown";
try {
  buildCommit =
    execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: appRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || "Unknown";
} catch {
  // Source archives and builds without Git metadata still produce a usable app.
}

export default defineConfig({
  root: appRoot,
  plugins: [vue()],
  base: "./",
  define: {
    __HUB_BUILD_TIME__: JSON.stringify(buildTime),
    __HUB_BUILD_COMMIT__: JSON.stringify(buildCommit),
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    outDir: "www",
    emptyOutDir: true,
  },
});
