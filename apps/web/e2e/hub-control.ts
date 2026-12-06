import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { FAKE_OIDC_URL, HUB_URL } from "./env";

const PIDFILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".e2e-hub.pid");
const HUB = HUB_URL;

function hubPid(): number {
  return Number(readFileSync(PIDFILE, "utf8").trim());
}

async function healthy(): Promise<boolean> {
  try {
    return (await fetch(`${HUB}/health`)).ok;
  } catch {
    return false;
  }
}

/**
 * Stops the e2e hub (e2e/start-hub.sh starts it again at once, same database and settings)
 * and resolves once the old process is gone. `waitForHub` waits for the new one.
 */
export async function killHub(): Promise<number> {
  const pid = hubPid();
  process.kill(pid, "SIGTERM");
  await expect
    .poll(() => {
      try {
        process.kill(pid, 0);
        return "running";
      } catch {
        return "gone";
      }
    }, { timeout: 15_000 })
    .toBe("gone");
  return pid;
}

export async function waitForHub(oldPid: number): Promise<void> {
  await expect.poll(async () => hubPid() !== oldPid && (await healthy()), { timeout: 30_000 }).toBe(true);
}

const MODEFILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".e2e-hub-mode");

/**
 * Restarts the e2e hub in dev mode (the default) or Google mode against the fake OpenID provider on
 * :4120 (milestone 7). Same database; resolves once GET /auth/config reports the new mode.
 */
export async function setHubMode(mode: "dev" | "google"): Promise<void> {
  writeFileSync(MODEFILE, mode);
  const old = await killHub();
  await waitForHub(old);
  await expect
    .poll(async () => {
      try {
        const res = await fetch(`${HUB}/auth/config`);
        return ((await res.json()) as { authMode: string }).authMode;
      } catch {
        return "down";
      }
    }, { timeout: 15_000 })
    .toBe(mode);
}

/** Who the fake Google signs in next (once). */
export async function nextGoogleIdentity(identity: { sub: string; email: string; name?: string }): Promise<void> {
  const res = await fetch(`${FAKE_OIDC_URL}/_fake/next`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identity: { email_verified: true, ...identity } }),
  });
  expect(res.ok).toBe(true);
}
