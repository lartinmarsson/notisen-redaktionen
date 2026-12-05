import { defineConfig, devices } from "@playwright/test";

/**
 * `pnpm test:e2e` starts everything it needs (see e2e/start-hub.sh and e2e/start-web.sh):
 * a hub on :4100 against a freshly created database `redaktionen_e2e`, and a production
 * build of the app on http://localhost:3100. Only PostgreSQL must be running.
 * Set E2E_SKIP_BUILD=1 to reuse the last build.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3100",
    trace: "off",
    screenshot: "only-on-failure",
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
      },
    },
  ],
  webServer: [
    {
      command: "bash e2e/start-hub.sh",
      url: "http://127.0.0.1:4100/health",
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "bash e2e/start-web.sh",
      url: "http://localhost:3100/logga-in",
      timeout: 300_000,
      reuseExistingServer: false,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
