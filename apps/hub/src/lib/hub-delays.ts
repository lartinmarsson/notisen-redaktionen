import { Worker } from "node:worker_threads";
import type { Database } from "../db/client.js";

type Pool = Pick<Database["pool"], "totalCount" | "idleCount" | "waitingCount">;

/** Separate from the in-loop metrics below. The probe only sees four numbers,
 * never messages, connection strings or the hub's environment. */
export function watchBlockedLoop(pool: Pool, unavailable: () => void) {
  const buffer = new SharedArrayBuffer(4 * BigInt64Array.BYTES_PER_ELEMENT);
  const samples = new BigInt64Array(buffer);
  const beat = () => {
    Atomics.store(samples, 1, BigInt(pool.totalCount));
    Atomics.store(samples, 2, BigInt(pool.idleCount));
    Atomics.store(samples, 3, BigInt(pool.waitingCount));
    Atomics.store(samples, 0, process.hrtime.bigint() / 1_000_000n);
  };
  beat();
  let worker: Worker;
  try {
    worker = new Worker(new URL("./stall-probe.mjs", import.meta.url), {
      workerData: buffer, env: {}, execArgv: [],
    });
  } catch {
    unavailable();
    return async () => {};
  }
  const timer = setInterval(beat, 1_000).unref();
  let stopping = false;
  worker.on("error", () => { /* exit below reports once */ });
  worker.once("exit", () => {
    clearInterval(timer);
    if (!stopping) unavailable();
  });
  worker.unref();
  return async () => {
    stopping = true;
    clearInterval(timer);
    await worker.terminate();
  };
}
type Sample = { loopDelayMs: number; poolWaitMs: number; dbConnections: number; dbIdle: number; dbWaiting: number; rssMiB: number };

/** Observe local stalls without issuing a health request or taking a DB connection.
 * A queue at consecutive samples may consist of different requests. */
export function watchHubDelays(pool: Pool, warn: (sample: Sample) => void, now = () => performance.now()) {
  const interval = 1_000;
  let last = now();
  let waitingSince: number | undefined;
  let lastWarning = -Infinity;
  const timer = setInterval(() => {
    const time = now();
    const loopDelayMs = Math.max(0, Math.round(time - last - interval));
    last = time;
    waitingSince = pool.waitingCount ? waitingSince ?? time : undefined;
    const poolWaitMs = waitingSince === undefined ? 0 : Math.round(time - waitingSince);
    if ((loopDelayMs < 2_000 && poolWaitMs < 5_000) || time - lastWarning < 30_000) return;
    lastWarning = time;
    warn({ loopDelayMs, poolWaitMs, dbConnections: pool.totalCount, dbIdle: pool.idleCount,
      dbWaiting: pool.waitingCount, rssMiB: Math.round(process.memoryUsage.rss() / 1_048_576) });
  }, interval);
  timer.unref();
  return () => clearInterval(timer);
}
