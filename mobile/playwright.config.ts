import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  testMatch: "browser-*.test.ts",
  use: { browserName: "chromium", screenshot: "only-on-failure", trace: "retain-on-failure" },
  webServer: {
    command: "bun tests/fixture/server.ts",
    url: "https://localhost:9443/api/health",
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    timeout: 30000,
  },
});
