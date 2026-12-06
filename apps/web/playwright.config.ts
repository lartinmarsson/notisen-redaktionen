import { defineConfig, devices } from "@playwright/test";
import { APP_URL, E2E_DB, HUB_URL } from "./e2e/env";

/**
 * `pnpm test:e2e` starts everything it needs (see e2e/start-hub.sh and e2e/start-web.sh):
 * a hub on :4100 against a freshly created database `redaktionen_e2e`, and a production
 * build of the app on http://localhost:3100. Only PostgreSQL must be running.
 * Set E2E_SKIP_BUILD=1 to reuse the last build. E2E_PORT_BASE and E2E_DB move the whole environment
 * (see e2e/env.ts), e.g. E2E_PORT_BASE=5100 E2E_DB=redaktionen_e2e_b for a second suite beside the first.
 */
// The start scripts read the same variables (with the same defaults).
process.env.E2E_DB = E2E_DB;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: APP_URL,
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
      url: `${HUB_URL}/health`,
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "bash e2e/start-web.sh",
      url: `${APP_URL}/logga-in`,
      timeout: 300_000,
      reuseExistingServer: false,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
