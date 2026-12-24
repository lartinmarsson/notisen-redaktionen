import { writeSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

// stderr via Node's stream is forwarded by the parent event loop. Use the
// descriptor directly so the record reaches container logs even during a hang.
const samples = new BigInt64Array(workerData);
let reported = 0n;
function check() {
  const last = Atomics.load(samples, 0);
  const silentMs = Number(process.hrtime.bigint() / 1_000_000n - last);
  if (!last || last === reported || silentMs < 10_000) return;
  const record = {
    level: 40, time: Date.now(), pid: process.pid, msg: "Hubben svarar inte på interna livstecken",
    silentMs, dbConnections: Number(Atomics.load(samples, 1)), dbIdle: Number(Atomics.load(samples, 2)),
    dbWaiting: Number(Atomics.load(samples, 3)), rssMiB: Math.round(process.memoryUsage.rss() / 1_048_576),
  };
  if (Atomics.load(samples, 0) !== last) return;
  reported = last;
  writeSync(2, JSON.stringify(record) + "\n");
}
check();
setInterval(check, 1_000);
parentPort.postMessage("ready");
