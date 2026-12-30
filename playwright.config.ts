import { defineConfig } from "@playwright/test";

const port = Number(process.env.PW_PORT ?? 8123);

// Each test gets a fresh browser profile, so tests never see each other's data or yours.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 4,
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: process.env.PW_CHANNEL ?? "msedge", // already installed on Windows
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  // All tests share one server. The owner's tests change the common criteria, so they run last.
  projects: [
    { name: "visitors", testIgnore: "rubric.spec.ts" },
    { name: "owner", testMatch: "rubric.spec.ts", dependencies: ["visitors"] },
  ],
  webServer: {
    command: `npx vite preview --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/api/status`,
    // Never calls real AI and never keeps data, whatever .env says. The owner key is only for this server.
    env: { CLOUDFLARE_ACCOUNT_ID: "", CLOUDFLARE_API_TOKEN: "", CREATIVE_GIT_LOCAL_STORE: "memory", OWNER_KEY: "e2e-owner-key-".padEnd(43, "0") },
    reuseExistingServer: false,
  },
});
