import { randomUUID } from "node:crypto";
import { RoutineRunsResponseSchema, type RoutineResponse } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { bots, routineRuns, routines } from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

// Only the local scheduler and scripted provider run here. No socket, credential or Slack connection.
const channel = "C0123456789";
const task = `Kolla Slack #nyheter (${channel})`;
const stamp = (start: string) => (Date.parse(start) / 1000).toFixed(3);
let t: TestHub;
let owner: Client;
let botId: string;
let routineId: string;
let bindingId: string;
let now: number;

beforeAll(async () => {
  now = Date.parse("2024-01-17T08:00:00Z");
  t = await startHub({ clock: { now: () => new Date(now) } });
  owner = await t.login("Martin");
});
afterAll(() => t.close());
beforeEach(async () => {
  t.script.reset();
  botId = (await owner.createBot(t, { selfCheck: "off", startWithoutApps: true })).id;
  const res = await owner.post<RoutineResponse>(`/bots/${botId}/routines`, {
    name: "Kanalbevakning", task, schedule: { kind: "interval", minutes: 15 }, delivery: "updates",
  });
  expect(res.status).toBe(201);
  routineId = res.body.routine.id;
  await bind();
});
afterEach(async () => {
  await t.hub.ctx.engine.idle();
  await t.hub.ctx.db.delete(routines).where(eq(routines.id, routineId));
});

async function bind() {
  bindingId = randomUUID();
  await t.hub.ctx.db.update(routines).set({
    slackWatchId: bindingId, slackWatchTokenEnc: "fixture-only", slackWatchLastAt: new Date(now),
  }).where(eq(routines.id, routineId));
}
async function stored() {
  return (await t.hub.ctx.db.select().from(routines).where(eq(routines.id, routineId)))[0]!;
}
async function history() {
  return RoutineRunsResponseSchema.parse((await owner.get(`/routines/${routineId}/runs`)).body).runs;
}
function wake(overrides: Partial<Parameters<typeof t.hub.ctx.routines.wakeSlack>[0]> = {}) {
  return t.hub.ctx.routines.wakeSlack({
    routineId, botId, ownerId: owner.user.id, bindingId, channel,
    ts: `${Math.floor(now / 1000)}.123456`, ...overrides,
  });
}

it("coalesces a burst through the normal background engine, leaves the quarter-hour clock intact and respects microseconds", async () => {
  const before = await stored();
  t.script.push({ text: "NYTT: En ny utställning öppnar på fredag." });
  const starts = await Promise.all(Array.from({ length: 8 }, () => wake()));
  expect(starts.filter(s => s === "queued")).toHaveLength(1);
  expect(starts).not.toContain("ignored");
  await t.hub.ctx.engine.idle();
  expect(t.script.requests).toHaveLength(1);
  expect((await stored()).nextRunAt).toEqual(before.nextRunAt);
  const rows = await history();
  expect(rows).toMatchObject([{
    trigger: "slack", scheduledFor: new Date(now + 123).toISOString(), status: "completed", deliveredTo: "updates",
  }]);
  const run = await owner.waitForRun(rows[0]!.runId!);
  expect(run).toMatchObject({ trigger: "routine", manual: false, triggerMessageId: null });
  expect((await owner.get(`/bots/${botId}/messages`)).body.messages).toMatchObject([
    { senderType: "bot", text: "En ny utställning öppnar på fredag." },
  ]);
  expect(await wake({ ts: stamp(run.startedAt!) + "000" })).toBe("covered");
  t.script.push({ text: "TYST" });
  expect(await wake({ ts: stamp(run.startedAt!) + "001" })).toBe("queued");
  await t.hub.ctx.engine.idle();
  expect(await history()).toMatchObject([
    { trigger: "slack", scheduledFor: run.startedAt, deliveredTo: null }, { trigger: "slack" },
  ]);
  t.script.push({ text: "TYST" });
  now += 15 * 60_000;
  await t.hub.ctx.routines.tick();
  await t.hub.ctx.engine.idle();
  expect(await history()).toMatchObject([
    { trigger: "schedule", scheduledFor: before.nextRunAt!.toISOString() }, { trigger: "slack" }, { trigger: "slack" },
  ]);
});

it("expires a Slack wake waiting behind foreground work one hour after the channel event", async () => {
  const eventAt = now - 2 * 60_000;
  t.script.push({ hang: true });
  const foreground = await owner.send(botId, "Sammanfatta anteckningarna.");
  try {
    await owner.waitForRun(foreground.runId!, ["running"]);
    expect(await wake({ ts: stamp(new Date(eventAt).toISOString()) })).toBe("queued");
    expect(await history()).toMatchObject([{
      trigger: "slack", scheduledFor: new Date(eventAt).toISOString(), status: "queued",
    }]);
    now += 59 * 60_000;
    await t.hub.ctx.engine.drainAll();
    expect(await history()).toMatchObject([{ trigger: "slack", status: "skipped", skipReason: "stale", runId: null }]);
  } finally {
    await owner.post(`/runs/${foreground.runId}/stop`);
  }
});

it("does not flood the history behind a queued schedule or a manual run that started too early", async () => {
  const { db } = t.hub.ctx;
  const [queued] = await db.insert(routineRuns).values({
    botId, routineId, status: "queued", trigger: "schedule", scheduledFor: new Date(now),
  }).returning();
  expect(await wake()).toBe("busy");
  expect(await history()).toHaveLength(1);
  await db.delete(routineRuns).where(eq(routineRuns.id, queued!.id));
  t.script.push({ hang: true });
  const manual = (await owner.post(`/routines/${routineId}/run`)).body.run;
  try {
    const active = await owner.waitForRun(manual.runId, ["running"]);
    expect(await wake({ ts: stamp(active.startedAt!) + "000" })).toBe("covered");
    const later = { ts: stamp(active.startedAt!) + "001" };
    expect(await Promise.all([wake(later), wake(later)])).toEqual(["busy", "busy"]);
    expect(await history()).toMatchObject([{ trigger: "manual", status: "running" }]);
  } finally {
    await owner.post(`/runs/${manual.runId}/stop`);
  }
});

it("does not rely on partial Slack windows or runs before the last edit", async () => {
  const { db, engine } = t.hub.ctx;
  t.script.push({ text: "TYST" }, { text: "TYST" }, { text: "TYST" });
  expect(await wake()).toBe("queued");
  await engine.idle();
  const first = (await history())[0]!;
  await db.update(routineRuns).set({ slackWindowIncomplete: true }).where(eq(routineRuns.id, first.id));
  expect(await wake()).toBe("queued");
  await engine.idle();
  expect(await wake()).toBe("covered");
  await db.update(routines).set({ updatedAt: new Date() }).where(eq(routines.id, routineId));
  expect(await wake()).toBe("queued");
  await engine.idle();
  expect(await history()).toHaveLength(3);
});

it("ignores stale or mismatched bindings, paused bots and incompatible schedules without creating history", async () => {
  const { db } = t.hub.ctx;
  for (const mismatch of [
    { routineId: randomUUID() }, { ownerId: randomUUID() }, { botId: randomUUID() },
    { bindingId: randomUUID() }, { channel: "C0987654321" }, { ts: "1.345x" }, { ts: "1700000000.1234567" },
  ]) expect(await wake(mismatch)).toBe("ignored");
  await db.update(bots).set({ paused: true }).where(eq(bots.id, botId));
  expect(await wake()).toBe("ignored");
  await db.update(bots).set({ paused: false }).where(eq(bots.id, botId));
  await db.update(routines).set({ important: true }).where(eq(routines.id, routineId));
  expect(await wake()).toBe("ignored");
  await db.update(routines).set({ important: false, task: "Kolla Slack #nyheter" }).where(eq(routines.id, routineId));
  expect(await wake()).toBe("ignored");
  await db.update(routines).set({ task, delivery: "thread" }).where(eq(routines.id, routineId));
  expect(await wake()).toBe("ignored");
  await db.update(routines).set({ delivery: "updates", schedule: { kind: "weekly", days: [1], times: ["09:00"] } })
    .where(eq(routines.id, routineId));
  expect(await wake()).toBe("ignored");
  expect(await history()).toEqual([]);
  expect(t.script.requests).toEqual([]);
});

it("preserves a paused watch but clears its binding atomically when instructions or delivery change", async () => {
  const path = "/routines/" + routineId;
  const cleared = { slackWatchId: null, slackWatchTokenEnc: null, slackWatchLastAt: null };
  expect((await owner.patch(path, { task, delivery: "updates", name: "Nytt namn" })).status).toBe(200);
  await owner.post(path + "/pause");
  expect(await wake()).toBe("ignored");
  await owner.post(path + "/resume");
  expect(await stored()).toMatchObject({ slackWatchId: bindingId, slackWatchTokenEnc: "fixture-only", slackWatchLastAt: new Date(now) });
  await owner.patch(path, { delivery: "decision" });
  expect(await stored()).toMatchObject(cleared);
  expect(await wake()).toBe("ignored");
  await bind();
  await owner.patch(path, { task: "Kolla Slack #annan (C0987654321)" });
  expect(await stored()).toMatchObject(cleared);
  expect(await wake({ channel: "C0987654321" })).toBe("ignored");
  expect(await history()).toEqual([]);
});
