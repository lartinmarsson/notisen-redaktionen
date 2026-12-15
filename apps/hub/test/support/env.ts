import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Config, configFromEnv } from "../../src/config.js";
import { generateVapidKeys } from "../../src/push/webpush.js";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://redaktionen:redaktionen@127.0.0.1:5432/redaktionen_test";

/** One key per test process, so separate app instances can read each other's secrets. */
const SECRETS_KEY = randomBytes(32).toString("base64");
/** N-01: a VAPID pair per test process (no test file generates and stores one in the shared database). */
const VAPID = generateVapidKeys();

export function testConfig(overrides: Partial<Config> = {}): Config {
  const base = configFromEnv({
    DATABASE_URL: TEST_DATABASE_URL,
    SECRETS_KEY,
    AUTH_MODE: "dev",
    DATA_DIR: mkdtempSync(path.join(tmpdir(), "redaktionen-test-")),
    PROVIDERS_FILE: path.join(tmpdir(), "does-not-exist-providers.json"),
    WEB_FETCH_ALLOW_LOOPBACK: "true",
    // Let the browser suites use an installed Chromium on Windows, with the
    // same temporary test profiles and local-only fixture origins.
    BROWSER_EXECUTABLE_PATH: process.env.BROWSER_EXECUTABLE_PATH,
    CONNECTOR_COMMANDS_ENABLED: "true",
    // Tests give access per bot; connector-auto-access.test.ts turns the default on.
    CONNECTOR_AUTO_ACCESS: "false",
    // Speed features that add model calls or change the history are off unless a test turns them on
    // (testConfig({ quickAck: true, contextResultMs: … })); the scripted models answer call by call.
    QUICK_ACK: "false",
    GOAL_CHECK: "false",
    // M1: the background memory extraction adds a model call; auto-memory.test.ts turns it on.
    AUTO_MEMORY: "false",
    AUTO_MEMORY_DELAY_SEC: "0",
    CONTEXT_RESULT_MINUTES: "0",
    TOOL_SEARCH_REMEMBER_HOURS: "0",
    MCP_TOOL_TIMEOUT_MS: "3000",
    MCP_CONNECT_TIMEOUT_MS: "5000",
    PROVIDER_RETRY_DELAY_MS: "20",
    SCHEDULER_INTERVAL_MS: "0",
    // G-09: the retention job stays off unless a test turns it on (it would add a summary row to the log).
    ACTIVITY_RETENTION_MONTHS: "0",
    // No test may reach the real Slack: an address nothing listens on unless a test points it at the fake.
    SLACK_API_BASE: "http://127.0.0.1:9/api",
    VAPID_PUBLIC_KEY: VAPID.publicKey,
    VAPID_PRIVATE_KEY: VAPID.privateKey,
  });
  return { ...base, ...overrides };
}
