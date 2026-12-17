import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, searchForWorkspaceRoot } from "vite";
import { diskMediaPlugin } from "./scripts/vite/disk-media-plugin.ts";
import { resolveAppCommit } from "./src/build-info.ts";

const appCommit = resolveAppCommit(process.env, (args) =>
  execFileSync("git", args, {
    cwd: import.meta.dirname,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }),
);
const appBuildTime = new Date().toISOString();
// app/package.json is the source of truth for the zvid version; Tauri reads it
// directly and Cargo.toml is kept in step by a unit test.
const appVersion = (
  JSON.parse(
    readFileSync(path.join(import.meta.dirname, "package.json"), "utf8"),
  ) as { version: string }
).version;

// Publishes the build's version and commit at /version.json so `curl` can
// tell which build is deployed.
function versionFilePlugin(): Plugin {
  return {
    name: "zvid-version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify(
          { version: appVersion, commit: appCommit, buildTime: appBuildTime },
          null,
          2,
        )}
`,
      });
    },
  };
}

// `vite build --mode e2e` builds what the browser tests load, including the
// smoke-test pages a normal build leaves out, into dist-e2e.
const E2E_PAGES = ["index.html", "export-smoke.html", "composition-smoke.html"];

export default defineConfig(({ mode }) => ({
  plugins: [react(), diskMediaPlugin(), versionFilePlugin()],
  ...(mode === "e2e"
    ? {
        build: {
          outDir: "dist-e2e",
          rollupOptions: {
            input: E2E_PAGES.map((page) =>
              path.resolve(import.meta.dirname, page),
            ),
          },
        },
      }
    : {}),
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_COMMIT__: JSON.stringify(appCommit),
    __APP_BUILD_TIME__: JSON.stringify(appBuildTime),
  },
  clearScreen: false,
  worker: {
    // The waveform peaks worker lazy-loads mediabunny, which needs chunking.
    format: "es",
  },
  server: {
    host: "0.0.0.0",
    port: 1420,
    strictPort: true,
    fs: {
      // @zvid/tokens is linked from ../packages/tokens; its fonts are served
      // from there in dev.
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        path.resolve(import.meta.dirname, "../packages/tokens"),
      ],
    },
    watch: {
      ignored: ["**/src-tauri/target/**", "**/export-bridge/target/**"],
    },
  },
}));
