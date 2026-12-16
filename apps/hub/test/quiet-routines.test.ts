import type { BotResponse, MessagesResponse, RoutineResponse, RoutineRunsResponse, RunDetailResponse } from "@redaktionen/shared";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { type Client, startHub, type TestHub, type WsClient } from "./support/harness.js";

const start = Date.parse("2024-02-01T08:00:00Z");
const quarter = 15 * 60_000;
let now = start;
let t: TestHub;
let owner: Client;
let ws: WsClient;
let routineId: string;
let botId: string;
const question = "Ska vi ändra rubriken i dagens artikel?";
const summary = "Kvartskontrollen är klar. Jag har granskat dagens artiklar och inga åtgärder behövs.";

beforeAll(async () => {
  t = await startHub({ clock: { now: () => new Date(now) } });
  owner = await t.login("Martin");
});
afterEach(async () => {
  ws?.close();
  await t.hub.ctx.engine.idle();
  if (routineId) await owner.del("/routines/" + routineId);
  routineId = "";
});
afterAll(() => t.close());

async function setup(delivery: "decision" | "updates" | "thread" = "decision") {
  now = start;
  t.script.reset();
  const bot = await owner.createBot(t, { selfCheck: "off" });
  botId = bot.id;
  const res = await owner.post<RoutineResponse>("/bots/" + botId + "/routines", {
    name: "Kvartskontroll", schedule: { kind: "interval", minutes: 15 }, delivery,
    task: "Kontrollera dagens artiklar.",
  });
  expect(res.status).toBe(201);
  routineId = res.body.routine.id;
  expect(res.body.routine.delivery).toBe(delivery);
  ws = await owner.ws();
}

async function history() {
  const res = await owner.get<RoutineRunsResponse>("/routines/" + routineId + "/runs?limit=100");
  expect(res.status).toBe(200);
  return res.body.runs;
}

async function chat() {
  const res = await owner.get<MessagesResponse>("/bots/" + botId + "/messages");
  expect(res.status).toBe(200);
  return res.body;
}

async function manual() {
  const res = await owner.post("/routines/" + routineId + "/run");
  expect(res.status).toBe(202);
  await t.hub.ctx.engine.idle();
  await ws.waitFor(event => event.type === "routine.run.updated" && event.run.id === res.body.run.id && !!event.run.endedAt);
  const [record] = await history();
  expect(record).toMatchObject({ trigger: "manual", status: "completed", id: res.body.run.id });
  expect(record!.costUsd).toBeGreaterThan(0);
  const detail = await owner.get<RunDetailResponse>("/runs/" + record!.runId);
  expect(detail.status).toBe(200);
  return detail.body;
}

async function expectQuiet() {
  expect(await chat()).toMatchObject({ messages: [], toolCalls: [], approvals: [] });
  expect(ws.ofType("message.created").filter(e => e.botId === botId)).toEqual([]);
  expect(ws.ofType("message.delta").filter(e => e.botId === botId)).toEqual([]);
  expect(ws.ofType("message.completed").filter(e => e.botId === botId)).toEqual([]);
  expect(ws.ofType("bot.updated").filter(e => e.bot.id === botId && e.bot.unreadCount !== 0)).toEqual([]);
  expect((await owner.get<BotResponse>("/bots/" + botId)).body.bot.unreadCount).toBe(0);
}

async function expectDecision() {
  const { messages } = await chat();
  expect(messages).toMatchObject([{ senderType: "bot", text: question }]);
  const created = ws.ofType("message.created").filter(e => e.botId === botId);
  expect(created.map(e => e.message.id)).toEqual([messages[0]!.id]);
  const deltas = ws.ofType("message.delta").filter(e => e.botId === botId).map(e => e.delta).join("");
  expect(created[0]!.message.text + deltas).not.toContain("BESLUT:");
  expect((await owner.get<BotResponse>("/bots/" + botId)).body.bot.unreadCount).toBe(1);
}

it.each(["TYST", summary])("keeps a manual check and its intermediate tool call in history only (%s)", async text => {
  await setup();
  t.script.push(
    { text: "Jag går igenom artiklarna.", toolCalls: [{ name: "get_current_time", args: {} }] },
    { text },
  );
  const { run, toolCalls } = await manual();
  expect(run).toMatchObject({ trigger: "routine", triggerMessageId: null, status: "completed" });
  expect(toolCalls).toMatchObject([{ tool: "get_current_time", outcome: "ok" }]);
  expect(t.script.requests).toHaveLength(2);
  await expectQuiet();
});

it("publishes only the decision once, even when the marker arrives in several chunks", async () => {
  await setup();
  t.script.push({ chunks: ["BES", "LUT:", " " + question] });
  const { run } = await manual();
  expect(run.triggerMessageId).toBeNull();
  await expectDecision();
});

it("keeps the single catch-up run quiet after missed checks", async () => {
  await setup();
  now += 3 * quarter;
  t.script.push({ text: "TYST" });
  await t.hub.ctx.routines.tick();
  await t.hub.ctx.engine.idle();
  const records = await history();
  expect(records).toMatchObject([{ status: "completed", trigger: "catch_up" }]);
  await ws.waitFor(event => event.type === "routine.run.updated" && event.run.id === records[0]!.id && !!event.run.endedAt);
  expect(t.script.requests).toHaveLength(1);
  await expectQuiet();
});

it("runs three hours of 15-minute checks without filling the chat, then posts one decision", async () => {
  await setup();
  for (let i = 1; i <= 12; i++) {
    now += quarter;
    t.script.push({ text: i % 2 === 0 ? summary : "TYST" });
    await Promise.all([t.hub.ctx.routines.tick(), t.hub.ctx.routines.tick()]);
    await t.hub.ctx.engine.idle();
  }
  const records = await history();
  expect(records).toHaveLength(12);
  expect(new Set(records.map(r => r.scheduledFor)).size).toBe(12);
  expect(records.every(r => r.status === "completed" && r.trigger === "schedule" && !!r.endedAt && !!r.runId)).toBe(true);
  await ws.waitFor(event => event.type === "routine.run.updated" && event.run.id === records[0]!.id && !!event.run.endedAt);
  expect(t.script.requests).toHaveLength(12);
  await expectQuiet();

  now += quarter;
  t.script.push({ text: "BESLUT: " + question });
  await t.hub.ctx.routines.tick();
  await t.hub.ctx.engine.idle();
  await ws.waitFor(event => event.type === "message.created" && event.botId === botId);
  const final = await history();
  expect(final).toHaveLength(13);
  expect(final[0]).toMatchObject({ status: "completed", trigger: "schedule" });
  expect((await owner.get<RunDetailResponse>("/runs/" + final[0]!.runId)).body.run.triggerMessageId).toBeNull();
  await expectDecision();
}, 60_000);

it("keeps the normal start card and unmarked result for an ordinary thread routine", async () => {
  await setup("thread");
  t.script.push({ text: summary });
  const { run } = await manual();
  expect((await chat()).messages).toMatchObject([
    { kind: "routine", senderType: "system", id: run.triggerMessageId },
    { senderType: "bot", text: summary },
  ]);
});

it("keeps only a new summary and does not send the same update again", async () => {
  await setup("updates");
  const alert = "Tre nya tips i #redaktionen. Ett gäller kvällens match.";
  for (const text of ["TYST", "NYTT: Inget nytt.", "NYTT: " + alert, "NYTT: " + alert]) {
    t.script.push({ text });
    await manual();
  }
  expect((await chat()).messages.map(m => m.text)).toEqual([alert]);
  expect((await history()).filter(rr => rr.deliveredTo === "updates")).toHaveLength(1);
});

it("restores an actual approval in an empty thread, and handles a queued check across reconciliation", async () => {
  await setup();
  t.script.push({ toolCalls: [{ name: "send_email", args: { to: "lab@example.invalid", subject: "Test", body: "Test" } }] });
  const { body } = await owner.post("/routines/" + routineId + "/run");
  await t.hub.ctx.engine.idle();
  const first = (await history()).find(rr => rr.id === body.run.id)!;
  expect((await owner.waitForRun(first.runId!, ["waiting_approval"])).status).toBe("waiting_approval");
  const page = await chat();
  expect(page.messages).toHaveLength(0);
  expect(page.approvals).toHaveLength(1);
  await owner.post("/runs/" + first.runId! + "/stop");
  await t.hub.ctx.engine.idle();

  t.script.push({ toolCalls: [{ name: "send_email", args: { to: "lab@example.invalid", subject: "Test", body: "Test" } }] });
  const pending = await owner.send(botId, "Mejla Anna");
  await owner.waitForRun(pending.runId!, ["waiting_approval"]);
  now += quarter;
  await t.hub.ctx.routines.tick();
  await t.hub.ctx.engine.reconcileAutomation(0);
  await t.hub.ctx.engine.drainAll();
  expect((await history())[0]?.status).toBe("queued");
  t.script.push({ text: "TYST" });
  await owner.post("/runs/" + pending.runId! + "/stop");
  await owner.waitForRun(pending.runId!);
  await t.hub.ctx.engine.idle();
  expect((await history())[0]?.status).toBe("completed");
  expect((await chat()).messages.some(m => m.kind === "routine")).toBe(false);
}, 35_000);
