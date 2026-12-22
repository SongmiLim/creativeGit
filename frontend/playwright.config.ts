import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const port = Number(process.env.PW_PORT ?? 8123);
// The environment created in the README, or any Python that has the backend installed.
const python =
  process.env.CREATIVE_GIT_PYTHON ??
  join(process.env.LOCALAPPDATA ?? homedir(), "CreativeGit", "venv", "Scripts", "python.exe");

export default defineConfig({
  testDir: "e2e",
  workers: 1, // tests in one run share a server; use --shard with different PW_PORTs to run in parallel
  fullyParallel: true,
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: process.env.PW_CHANNEL ?? "msedge", // already installed on Windows
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  // Serves the built UI with a throwaway database. Never touches real projects.
  webServer: {
    command: `"${python}" -m creative_git --port ${port}`,
    cwd: "../backend",
    url: `http://127.0.0.1:${port}/api/status`,
    env: { CREATIVE_GIT_DATA_DIR: mkdtempSync(join(tmpdir(), "creative-git-e2e-")), CREATIVE_GIT_WORKFLOW: "mock-v0" },
    reuseExistingServer: false,
  },
});
