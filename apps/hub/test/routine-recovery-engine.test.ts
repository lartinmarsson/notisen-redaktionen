import type { Routine, RoutineRun } from "@redaktionen/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTINE_DELAY } from "../src/automation/routine-recovery.js";
import { ProviderError } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const at = (minute: number) => new Date(Date.parse("2026-03-23T08:00:00Z") + minute * 60_000);
let now = at(0);
let t: TestHub;
let owner: Client;
let routine: Routine;
const service = () => t.hub.ctx.routines;
const current = async (): Promise<Routine> => (await owner.get("/routines/" + routine.id)).body.routine;
const history = (): Promise<RoutineRun[]> => service().history(routine.id, 12);
const network = { error: new ProviderError("network", "Nätfel") };
const read = { toolCalls: [{ name: "get_current_time", args: {} }] };

async function tick(minute: number) {
  now = at(minute);
  await service().tick();
  await t.hub.ctx.engine.idle();
}

beforeAll(async () => {
  t = await startHub({ clock: { now: () => new Date(now) }, config: { providerRetryDelayMs: 1 } });
  owner = await t.login("Martin");
});
afterAll(() => t.close());
beforeEach(async () => {
  t.script.reset();
  now = at(0);
  const bot = await owner.createBot(t);
  const res = await owner.post("/bots/" + bot.id + "/routines", {
    name: "Kontroll", task: "Kontrollera läget", delivery: "updates", schedule: { kind: "interval", minutes: 5 },
  });
  expect(res.status).toBe(201);
  routine = res.body.routine;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.hub.ctx.engine.idle();
  await owner.post("/routines/" + routine.id + "/pause");
});

describe("scheduled model recovery", () => {
  it("keeps the normal schedule after a recovery, without chat noise or replay", async () => {
    const notice = vi.spyOn(t.hub.ctx.notifications, "notify");
    const rate = { error: new ProviderError("http", "SECRET", "", 429, 1) };
    for (const [minute, next] of [[5, 10], [10, 20], [20, 40], [40, 80]] as const) {
      if (minute === 10) t.script.push(rate, rate, rate, rate);
      else t.script.push(read, network, network);
      await tick(minute);
      expect(await current()).toMatchObject({ status: "active", consecutiveFailures: 0,
        updatedAt: routine.updatedAt, nextRunAt: at(next).toISOString() });
      const [last] = await history();
      expect(last?.status).toBe("failed");
      expect(last?.error).toContain("Rutinen fortsätter automatiskt");
      expect(last?.error).not.toContain("SECRET");
      expect((await owner.get("/runs/" + last?.runId)).body.run.statusLine).toBe(ROUTINE_DELAY);
    }
    await tick(79);
    expect(await history()).toHaveLength(4);
    expect(notice.mock.calls.filter(([input]) => input.kind === "run_failed")).toHaveLength(1);
    expect((await owner.get("/bots/" + routine.botId + "/messages")).body.messages).toEqual([]);
    t.script.push({ text: "TYST" });
    await tick(80);
    expect((await history())[0]?.status).toBe("completed");
    expect((await current()).nextRunAt).toBe(at(85).toISOString());
    t.script.push(network, network);
    await tick(85);
    expect((await current()).nextRunAt).toBe(at(90).toISOString());
  });

  it("keeps normal failure handling after a write, for authentication errors and for manual runs", async () => {
    t.script.push({ toolCalls: [{ name: "write_file", args: { path: "test.txt", content: "en gång" } }] }, network, network);
    await tick(5);
    expect((await current()).consecutiveFailures).toBe(1);
    const [first] = await history();
    expect((await owner.get("/runs/" + first?.runId)).body.toolCalls).toMatchObject([{ tool: "write_file", outcome: "ok" }]);
    t.script.push({ error: new ProviderError("auth", "HTTP 429", "", 401) });
    await tick(10);
    expect((await current()).consecutiveFailures).toBe(2);
    t.script.push(network, network);
    await owner.post("/routines/" + routine.id + "/run");
    await t.hub.ctx.engine.idle();
    expect(await current()).toMatchObject({ status: "paused", pausedReason: "failures", nextRunAt: null });
    await tick(60);
    expect(await history()).toHaveLength(3);
  });

  it("honours an owner pause during completion", async () => {
    const finish = service().runEnded.bind(service());
    vi.spyOn(service(), "runEnded").mockImplementationOnce(async (run, end) => {
      await owner.post("/routines/" + routine.id + "/pause");
      return finish(run, end);
    });
    t.script.push(network, network);
    await tick(5);
    expect(await current()).toMatchObject({ status: "paused", pausedReason: "owner", nextRunAt: null });
    await tick(60);
    expect(await history()).toHaveLength(1);
  });
});
