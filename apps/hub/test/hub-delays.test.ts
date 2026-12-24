import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { watchBlockedLoop, watchHubDelays } from "../src/lib/hub-delays.js";

afterEach(() => { vi.useRealTimers(); });

it("writes one numerical warning independently while the main thread is blocked, then shuts down", async () => {
  const probe = new URL("../src/lib/stall-probe.mjs", import.meta.url);
  const { stderr } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import { Worker } from "node:worker_threads";
    import { once } from "node:events";
    const data = new SharedArrayBuffer(32);
    const samples = new BigInt64Array(data);
    samples.set([process.hrtime.bigint() / 1000000n - 15000n, 8n, 2n, 5n]);
    const worker = new Worker(new URL(${JSON.stringify(probe.href)}), { workerData: data, env: {}, execArgv: [] });
    const ready = once(worker, "message");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1400);
    await ready;
    await worker.terminate();
  `], { timeout: 5000 });
  const record = JSON.parse(stderr.trim());
  expect(record).toMatchObject({ level: 40, dbConnections: 8, dbIdle: 2, dbWaiting: 5 });
  expect(record.silentMs).toBeGreaterThanOrEqual(15000);
  expect(record.rssMiB).toBeGreaterThan(0);
}, 7000);

it("ends the independent probe without a spurious failure", async () => {
  const warn = vi.fn();
  const close = watchBlockedLoop({ totalCount: 2, idleCount: 0, waitingCount: 0 }, warn);
  await close();
  expect(warn).not.toHaveBeenCalled();
});

it("reports a stalled loop on recovery, limits warning frequency and stops cleanly", () => {
  vi.useFakeTimers();
  const warn = vi.fn();
  let time = 0;
  const stop = watchHubDelays({ totalCount: 2, idleCount: 1, waitingCount: 0 }, warn, () => time);
  time = 3_120;
  vi.advanceTimersByTime(1_000);
  expect(warn).toHaveBeenCalledWith({ loopDelayMs: 2_120, poolWaitMs: 0,
    dbConnections: 2, dbIdle: 1, dbWaiting: 0, rssMiB: expect.any(Number) });
  time += 5_000;
  vi.advanceTimersByTime(1_000);
  expect(warn).toHaveBeenCalledTimes(1);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("separates sustained database queues from brief load without making any queries", () => {
  vi.useFakeTimers();
  const warn = vi.fn();
  const pool = { totalCount: 10, idleCount: 0, waitingCount: 2 };
  const stop = watchHubDelays(pool, warn, Date.now);
  vi.advanceTimersByTime(4_000);
  pool.waitingCount = 0;
  vi.advanceTimersByTime(2_000);
  pool.waitingCount = 3;
  vi.advanceTimersByTime(5_000);
  expect(warn).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);
  expect(warn).toHaveBeenCalledWith(expect.objectContaining({ loopDelayMs: 0, poolWaitMs: 5_000, dbWaiting: 3 }));
  vi.advanceTimersByTime(30_000);
  expect(warn).toHaveBeenCalledTimes(2);
  stop();
});
