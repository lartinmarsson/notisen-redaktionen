import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";

const PIDFILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".e2e-hub.pid");
const HUB = "http://127.0.0.1:4100";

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
