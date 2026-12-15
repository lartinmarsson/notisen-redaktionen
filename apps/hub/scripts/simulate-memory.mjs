// No database, credentials, LLM or network. Run each seed in its own process.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const summary = { intentChecks: 0, sequences: 0, turns: 0, expectedPromotions: 0, falsePromotions: 0,
  missedPromotions: 0, restarts: 0, mismatches: 0 };
function run(name, seed, scale) {
  const child = spawnSync(process.execPath, ["--import", "tsx", name, String(seed), String(scale)], {
    cwd: dir, encoding: "utf8", windowsHide: true,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    console.error(name, seed, child.stderr, child.stdout);
    process.exitCode = 1;
    if (!child.stdout) throw Error("Simulation failed");
  }
  return JSON.parse(child.stdout);
}
for (const [seed, count] of [[20261215, 8000], [20270117, 8000], [137101, 14000]]) {
  const r = run("simulate-memory-intent.mjs", seed, count);
  summary.intentChecks += r.total;
  summary.mismatches += r.mismatches;
  console.log(JSON.stringify({ seed, checks: r.total, distinctTexts: r.distinctTexts, mismatches: r.mismatches }));
}
for (const [seed, count] of [[73129, 2000], [189007, 2500], [115071, 3000]]) {
  const r = run("simulate-memory-corrections.ts", seed, count);
  for (const key of ["sequences", "turns", "falsePromotions", "missedPromotions", "restarts"]) summary[key] += r[key];
  summary.expectedPromotions += r.expected;
  summary.mismatches += Object.values(r.failures).reduce((a, b) => a + b, 0);
  console.log(JSON.stringify({ seed, turns: r.turns, accepted: r.accepted, failures: r.failures }));
}
console.log(JSON.stringify(summary));
