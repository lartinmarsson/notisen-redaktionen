/**
 * Where the e2e environment lives. One base port (E2E_PORT_BASE, default 4100) gives all of them, so two
 * suites (e.g. two worktrees) can run side by side on different bases and databases (E2E_DB):
 * hub = base, app = base − 1000, fake Slack = base + 10, fake OpenID = base + 20, fake site = base + 90.
 * The defaults are the ports and database the suite always used. Read by playwright.config.ts and the helpers;
 * e2e/start-hub.sh and e2e/start-web.sh compute the same from the same variables.
 */
const raw = process.env.E2E_PORT_BASE;
export const PORT_BASE = raw ? Number.parseInt(raw, 10) : 4100;
if (!Number.isInteger(PORT_BASE) || PORT_BASE < 2000 || PORT_BASE > 60000) throw new Error(`E2E_PORT_BASE must be a port number, got ${raw}`);

export const HUB_PORT = PORT_BASE;
export const APP_PORT = PORT_BASE - 1000;
export const FAKE_SLACK_PORT = PORT_BASE + 10;
export const FAKE_OIDC_PORT = PORT_BASE + 20;
export const SITE_PORT = PORT_BASE + 90;

/** The app as the browser sees it. */
export const APP_URL = `http://localhost:${APP_PORT}`;
/** The hub, directly. */
export const HUB_URL = `http://127.0.0.1:${HUB_PORT}`;
export const FAKE_SLACK_URL = `http://127.0.0.1:${FAKE_SLACK_PORT}`;
export const FAKE_OIDC_URL = `http://127.0.0.1:${FAKE_OIDC_PORT}`;
export const E2E_DB = process.env.E2E_DB || "redaktionen_e2e";
