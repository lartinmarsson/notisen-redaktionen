import { expect, test } from "@playwright/test";
import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { qk } from "../src/lib/queries";
import { recoverQuietThreads } from "../src/lib/quiet-threads";

// Only the read queries are installed. No socket, hub, user or model required.
function fixture(kind: "dm" | "group" | "slack" = "dm", draft = true) {
  const qc = new QueryClient();
  const start = Date.now();
  const key = kind === "dm" ? qk.messages("a") : kind === "group" ? qk.groupMessages("a") : qk.slackThread("a");
  const run = { id: "run", trigger: "message", status: "running", updatedAt: new Date(start).toISOString() };
  const done = { ...run, status: "completed", updatedAt: new Date(start + 1_000).toISOString() };
  const snapshot = (completed: boolean) => ({
    pages: [{ runs: [completed ? done : run], messages: completed || draft
      ? [{ id: "m", runId: run.id, text: completed ? "Klart" : "", status: completed ? "complete" : "streaming" }] : [] }],
  });
  const reads: string[] = [];
  const cleanup: (() => void)[] = [];
  function observe(key: QueryKey, initial: object, read: () => object) {
    qc.setQueryData(key, initial, { updatedAt: start });
    const observer = new QueryObserver(qc, {
      queryKey: key, staleTime: Infinity,
      queryFn: async () => { reads.push(String(key[0])); return read(); },
    });
    cleanup.push(observer.subscribe(() => {}));
  }
  let server = async () => ({ runs: [done] });
  if (kind === "dm") observe(qk.runs("a"), { runs: [run] }, () => server());
  if (kind === "group") observe(qk.groups, { groups: [{ id: "a", activeRunId: "run", queuedBotIds: [] }] },
    () => ({ groups: [{ id: "a", activeRunId: null, queuedBotIds: [] }] }));
  observe(key, snapshot(false), () => snapshot(true));
  qc.setQueryData(qk.messages("other"), snapshot(false));
  return {
    qc, run, reads, key,
    serve(fn: typeof server) { server = fn; },
    check(ms: number, returning = false) { return recoverQuietThreads(qc, returning, start + ms); },
    text: (queryKey: QueryKey = key) => qc.getQueryData<ReturnType<typeof snapshot>>(queryKey)?.pages[0]?.messages[0]?.text,
    close() { cleanup.forEach(stop => stop()); qc.clear(); },
  };
}

for (const kind of ["dm", "group", "slack"] as const) {
  test("recovers both missed completion events in an open " + kind + " without a socket close", async () => {
    const f = fixture(kind);
    try {
      await f.check(89_999);
      expect(f.reads).toEqual([]);
      await f.check(90_000);
      expect(f.text()).toBe("Klart");
      expect(f.text(qk.messages("other"))).toBe("");
      const reads = f.reads.slice();
      await f.check(300_000);
      expect(f.reads).toEqual(reads);
      expect(f.qc.getMutationCache().getAll()).toHaveLength(0);
    } finally { f.close(); }
  });
}

test("returning to a silent chat recovers even a completely missing reply and coalesces focus events", async () => {
  const f = fixture("dm", false);
  try {
    await f.check(14_999, true);
    expect(f.reads).toEqual([]);
    await Promise.all([f.check(15_000, true), f.check(15_001, true)]);
    expect(f.reads).toEqual(["runs", "messages"]);
    expect(f.text()).toBe("Klart");
  } finally { f.close(); }
});

test("only checks the run summary for unchanged slow work and skips pending user decisions", async () => {
  const f = fixture("dm", false);
  try {
    f.serve(async () => ({ runs: [f.run] }));
    await f.check(90_000);
    await f.check(100_000, true);
    await f.check(150_000);
    expect(f.reads).toEqual(["runs"]);
    const waiting = { ...f.run, status: "waiting_approval" };
    f.qc.setQueryData(qk.runs("a"), { runs: [waiting] });
    f.qc.setQueryData(f.key, { pages: [{ runs: [waiting], messages: [] }] });
    await f.check(300_000);
    expect(f.reads).toEqual(["runs"]);
  } finally { f.close(); }
});

test("a fresh run list does not hide a stale chat and an open group approval does not poll", async () => {
  const f = fixture("dm", false);
  const group = fixture("group", false);
  try {
    f.qc.setQueryData(qk.runs("a"), { runs: [{ ...f.run, status: "completed" }] });
    group.qc.setQueryData(group.key, { pages: [{ runs: [{ ...group.run, status: "waiting_approval" }], messages: [] }] });
    await f.check(100_000);
    await group.check(100_000);
    expect(f.text()).toBe("Klart");
    expect(group.reads).toEqual([]);
  } finally { f.close(); group.close(); }
});

test("a stale queue count is refreshed with the owner's bot when the job has started", async () => {
  const f = fixture("dm", false);
  const waiting = { bots: [{ id: "a", queuedMessages: 2 }] };
  const cleared = { bots: [{ id: "a", queuedMessages: 0 }] };
  f.qc.setQueryData(qk.bots, waiting);
  f.qc.setQueryData(qk.runs("a"), { runs: [] });
  f.qc.setQueryData(f.key, { pages: [{ runs: [], messages: [] }] });
  const observer = new QueryObserver(f.qc, { queryKey: qk.bots, staleTime: Infinity, queryFn: async () => cleared });
  const unsubscribe = observer.subscribe(() => {});
  try {
    await f.check(100_000);
    expect(f.qc.getQueryData(qk.bots)).toEqual(cleared);
    expect(f.text()).toBe("Klart");
  } finally { unsubscribe(); f.close(); }
});

test("does not fetch an old chat after the user switches while checking status", async () => {
  const f = fixture();
  let release!: () => void;
  f.serve(() => new Promise(resolve => { release = () => resolve({ runs: [] }); }));
  const checking = f.check(90_000);
  f.close();
  release();
  await checking;
  expect(f.reads).toEqual(["runs"]);
});
