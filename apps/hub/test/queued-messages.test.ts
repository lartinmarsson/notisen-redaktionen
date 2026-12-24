import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { messages, models, runQueue, runs } from "../src/db/schema.js";
import { privateThreadId } from "../src/services/bots.js";
import { insertMessageRow } from "../src/services/messages.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub, owner: Client, other: Client;
const held: { botId: string; runId: string }[] = [];
beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Martin");
  other = await t.login("Fredrik");
});
afterEach(async () => {
  await t.hub.ctx.engine.idle();
  vi.restoreAllMocks();
  t.script.reset();
  // The next suite starts another hub against the same test database.
  // It must not recover these deliberately parked or malformed fixtures.
  if (held.length) {
    const fixtures = held.splice(0);
    await t.hub.ctx.db.update(runQueue).set({ status: "cancelled" }).where(and(
      inArray(runQueue.botId, fixtures.map(f => f.botId)), eq(runQueue.status, "waiting")));
    await t.hub.ctx.db.update(runs).set({ status: "stopped", endedAt: new Date() }).where(and(
      inArray(runs.id, fixtures.map(f => f.runId)), eq(runs.status, "running")));
  }
});
afterAll(() => t.close());

// Hold the private thread without external webhook or provider calls.
async function setup(trigger: "webhook" | "message" = "webhook") {
  const { db } = t.hub.ctx;
  const bot = await owner.createBot(t, { selfCheck: "off" });
  const threadId = await privateThreadId(db, bot.id);
  const [active] = await db.insert(runs).values({ botId: bot.id, threadId, trigger, status: "running" }).returning();
  held.push({ botId: bot.id, runId: active!.id });
  const path = "/bots/" + bot.id + "/queued-messages";
  const send = async (text: string, replyToId?: string) => {
    const res = await owner.post("/bots/" + bot.id + "/messages", { text, replyToId });
    expect(res.body).toMatchObject({ runId: null, steered: false });
    return res.body.message as { id: string; updatedAt: string };
  };
  const release = () => db.update(runs).set({ status: "completed", endedAt: new Date() }).where(eq(runs.id, active!.id));
  return { db, bot, path, threadId, send, release, active: active! };
}
const cancelUrl = (path: string, m: { id: string; updatedAt: string }) =>
  path + "/" + m.id + "?expectedUpdatedAt=" + encodeURIComponent(m.updatedAt);

it.each(["command", "button", "emergency"])("shows every queued DM as stopped after a %s stop", async mode => {
  const { db, bot, path, send, active, release } = await setup();
  const pending = [await send("Första frågan"), await send("En fråga till")];
  // A queue can contain an older DM from before migration 0063 and a new one.
  await db.update(runQueue).set({ independent: null }).where(eq(runQueue.messageId, pending[0]!.id));
  const socket = await owner.ws();
  try {
    if (mode === "command") {
      expect(await owner.send(bot.id, "Stopp!")).toMatchObject({ runId: active.id, steered: true });
      await release();
    } else if (mode === "button") {
      expect((await owner.post("/runs/" + active.id + "/stop")).body.run.status).toBe("stopped");
    } else {
      await t.hub.ctx.engine.stop(active.id, "emergency");
    }
    for (const m of pending) {
      const [row] = await db.select().from(messages).where(eq(messages.id, m.id));
      expect(row).toMatchObject({ status: "stopped", runId: null });
      expect(row!.updatedAt.getTime()).toBeGreaterThan(Date.parse(m.updatedAt));
      await socket.waitFor(e => e.type === "message.completed" && e.message.id === m.id && e.message.status === "stopped");
      expect((await owner.del(cancelUrl(path, m))).status).toBe(409);
    }
    expect((await owner.get(path)).body.messages).toEqual([]);
    expect((await owner.get("/bots/" + bot.id)).body.bot.queuedMessages).toBe(0);
    expect(t.script.requests).toHaveLength(0);
  } finally { socket.close(); }
});

it("preserves the reserved decision between queued DMs when the owner sends Stopp", async () => {
  const { db, bot, threadId, send, release } = await setup();
  await send("Första frågan");
  const card = await insertMessageRow(db, { threadId, senderType: "user", senderUserId: owner.user.id, text: "Mitt beslut" });
  const runId = randomUUID();
  await db.insert(runQueue).values({ botId: bot.id, threadId, trigger: "message", messageId: card.id, runId });
  await send("Andra frågan");
  await owner.send(bot.id, "Stopp!");
  expect((await db.select().from(runQueue).where(eq(runQueue.messageId, card.id)))[0]).toMatchObject({ status: "waiting", runId });
  expect((await db.select().from(messages).where(eq(messages.id, card.id)))[0]).toMatchObject({ status: "complete", runId: null });
  t.script.push({ text: "Klart." });
  await release();
  await t.hub.ctx.engine.drain(threadId);
  await t.hub.ctx.engine.idle();
  expect((await db.select().from(messages).where(eq(messages.id, card.id)))[0]!.runId).toBe(runId);
});

it("queues independent work during a private run, while steering, stop and idle sends keep their semantics", async () => {
  const { db, bot, threadId, active, path, release } = await setup("message");
  const send = async (text: string, independent: boolean) =>
    (await owner.post("/bots/" + bot.id + "/messages", { text, independent })).body;
  const queued = await send("Min egna uppgift", true);
  expect(queued).toMatchObject({ runId: null, steered: false });
  expect(await send("Förtydligande", false)).toMatchObject({ runId: active.id, steered: true });
  expect(await send("Stopp!", true)).toMatchObject({ runId: active.id, steered: true });
  expect((await owner.get(path)).body.messages).toMatchObject([{ id: queued.message.id }]);
  expect(t.script.requests).toHaveLength(0);
  await release();
  t.script.push({ text: "Svar på uppgiften" }, { text: "Nästa svar" });
  await t.hub.ctx.engine.drain(threadId);
  await t.hub.ctx.engine.idle();
  const [turn] = await db.select().from(runs).where(eq(runs.triggerMessageId, queued.message.id));
  expect(turn).toMatchObject({ status: "completed", trigger: "message" });
  expect(turn!.id).not.toBe(active.id);
  const direct = await send("En ny fråga", true);
  expect(direct).toMatchObject({ runId: expect.any(String), steered: false });
  await t.hub.ctx.engine.idle();
  expect((await owner.get(path)).body.messages).toEqual([]);
});

it.each(["before", "after"])("keeps a card open when a new independent task arrives %s parking", async when => {
  const bot = await owner.createBot(t, { selfCheck: "off" });
  const { engine, gateway } = t.hub.ctx;
  const text = "Min nya fristående fråga";
  const send = () => owner.post("/bots/" + bot.id + "/messages", { text, independent: true });
  let queued: Awaited<ReturnType<typeof send>> | undefined;
  if (when === "before") {
    const invoke = gateway.invoke.bind(gateway);
    vi.spyOn(gateway, "invoke").mockImplementationOnce(async input => {
      const out = await invoke(input);
      if (out.kind === "approval_required") queued = await send();
      return out;
    });
  }
  t.script.push(
    { toolCalls: [{ name: "ask_owner", args: { fraga: "Vilken dag passar?", bakgrund: "Jag föreslår måndag för att börja veckan med detta.",
      alternativ: [{ text: "Måndag" }, { text: "Tisdag" }] } }] },
    { text: "Då väljer vi måndag." }, { text: "Här är mitt nya svar." },
  );
  const { runId } = await owner.send(bot.id, "Visa mig två knappalternativ för dag.");
  await engine.idle();
  if (when === "after") queued = await send();
  expect(queued?.body).toMatchObject({ runId: null, steered: false });
  expect((await owner.get("/runs/" + runId)).body.run.status).toBe("waiting_approval");
  const card = (await owner.get("/approvals?status=pending&botId=" + bot.id)).body.approvals[0];
  expect(card).toMatchObject({ status: "pending", closedByMessage: false });
  expect((await owner.post("/approvals/" + card.id + "/decision", { decision: "allow_once", choice: 0 })).status).toBe(200);
  await engine.idle();
  expect(t.script.requests).toHaveLength(3);
  expect(JSON.stringify(t.script.requests.slice(0, 2))).not.toContain(text);
  expect(JSON.stringify(t.script.requests[2])).toContain(text);
});

it("keeps an independent task separate on both sides, even after an edit and concurrent drains", async () => {
  const { db, bot, path, threadId, release, send } = await setup();
  const first = await send("En tidigare fråga");
  const separate = (await owner.post("/bots/" + bot.id + "/messages", { text: "Eget ärende", independent: true })).body.message;
  const next = await send("Ny fråga efteråt");
  const last = await send("Hör ihop med den senaste frågan");
  expect((await owner.patch(path + "/" + separate.id, { text: "En ny beställning", expectedUpdatedAt: separate.updatedAt })).status).toBe(200);
  t.script.push({ text: "Första svaret." }, { text: "Andra svaret." }, { text: "Tredje svaret." });
  await release();
  const { engine } = t.hub.ctx;
  await Promise.all([engine.drain(threadId), engine.drain(threadId)]);
  await engine.idle();
  const queue = await db.select().from(runQueue).where(eq(runQueue.threadId, threadId)).orderBy(runQueue.createdAt);
  expect(queue).toMatchObject([first, separate, next, last].map(m => ({ messageId: m.id, status: "started" })));
  expect(new Set(queue.map(m => m.runId)).size).toBe(3);
  expect(queue[2]!.runId).toBe(queue[3]!.runId);
  expect(t.script.requests).toHaveLength(3);
  expect(JSON.stringify(t.script.requests[0])).not.toContain("En ny beställning");
  expect(JSON.stringify(t.script.requests[1])).toContain("En ny beställning");
  expect(JSON.stringify(t.script.requests[1])).not.toContain("Ny fråga efteråt");
});

it("splits a DM burst at each change of tier or model, keeping priority local to the matching turn", async () => {
  const { db, bot, threadId, release } = await setup();
  const modelId = await t.scriptedModel("scripted-queued");
  const ids: string[] = [];
  for (const choice of [
    {}, { tier: "heavy" }, { tier: "heavy", important: true }, { tier: "light" },
    { modelId }, { modelId }, { modelId: t.scriptedModelId }, {},
  ]) {
    const res = await owner.post("/bots/" + bot.id + "/messages", { text: "Fråga nummer " + ids.length, ...choice });
    expect(res.body).toMatchObject({ runId: null, steered: false });
    ids.push(res.body.message.id);
  }
  t.script.push(...Array.from({ length: 10 }, () => ({ text: "Här är mitt svar." })));
  await release();
  await t.hub.ctx.engine.drain(threadId);
  await t.hub.ctx.engine.idle();
  const rows = await db.select().from(runs).where(eq(runs.threadId, threadId)).orderBy(runs.createdAt);
  const tasks = rows.filter(r => r.trigger === "message");
  expect(tasks).toMatchObject([
    { triggerMessageId: ids[0], requestedTier: null, requestedModelId: null, important: false },
    { triggerMessageId: ids[1], requestedTier: "heavy", tierReason: "message_lock", important: true },
    { triggerMessageId: ids[3], requestedTier: "light", tierReason: "message_lock", important: false },
    { triggerMessageId: ids[4], requestedModelId: modelId, modelId, tierReason: "message_lock", important: false },
    { triggerMessageId: ids[6], requestedModelId: t.scriptedModelId, tierReason: "message_lock", important: false },
    { triggerMessageId: ids[7], requestedTier: null, requestedModelId: null, important: false },
  ]);
  expect(tasks.every(r => r.status === "completed")).toBe(true);
  const queue = await db.select().from(runQueue).where(eq(runQueue.threadId, threadId)).orderBy(runQueue.createdAt);
  expect(queue.map(m => m.runId)).toEqual([0, 1, 1, 2, 3, 3, 4, 5].map(i => tasks[i]!.id));
  expect(JSON.stringify(t.script.requests[0])).not.toContain("Fråga nummer 1");
});

it("does not silently replace an explicit model disabled while waiting", async () => {
  const { db, bot, threadId, release } = await setup();
  const modelId = await t.scriptedModel("scripted-disabled-in-queue");
  const sent = await owner.post("/bots/" + bot.id + "/messages", { text: "Endast den valda modellen", modelId });
  expect(sent.body.runId).toBeNull();
  await db.update(models).set({ enabled: false }).where(eq(models.id, modelId));
  await release();
  await t.hub.ctx.engine.drain(threadId);
  await t.hub.ctx.engine.idle();
  const [task] = await db.select().from(runs).where(eq(runs.triggerMessageId, sent.body.message.id));
  expect(task).toMatchObject({ status: "failed", requestedModelId: modelId, fallbackFromModelName: null });
  expect(t.script.requests).toHaveLength(0);
});

it("edits only text, preserves attachments, reply, priority and queue order, then cancels one pending DM in realtime", async () => {
  const { path, db, threadId, bot, send } = await setup();
  const socket = await owner.ws();
  try {
    const first = await send("Första frågan");
    const files = [{ name: "test.png", path: "/workspace/test.png", size: 125 }];
    const second = await insertMessageRow(db, { threadId, senderType: "user", senderUserId: owner.user.id,
      text: "Titta på kartan", files, important: true, replyToId: first.id });
    await db.insert(runQueue).values({ botId: bot.id, threadId, trigger: "message", messageId: second.id });
    const queue = (await owner.get(path)).body.messages;
    expect(queue).toMatchObject([{ id: first.id }, { id: second.id, files }]);
    const url = path + "/" + second.id;
    const expectedUpdatedAt = queue[1].updatedAt;
    for (const patch of [{ text: "test" }, { text: " ", expectedUpdatedAt }, { text: "Stopp!", expectedUpdatedAt },
      { text: "Hämta", expectedUpdatedAt, files: [] }, { text: "Test", expectedUpdatedAt, important: false }]) {
      expect((await owner.patch(url, patch)).status).toBe(400);
    }
    const edit = await owner.patch(url, { text: "  Bedöm bilden  ", expectedUpdatedAt });
    expect(edit.status).toBe(200);
    expect(edit.body.message).toMatchObject({ id: second.id, files, text: "Bedöm bilden", replyToId: first.id, important: true });
    expect(edit.body.message.updatedAt).not.toBe(expectedUpdatedAt);
    await socket.waitFor(e => e.type === "message.completed" && e.message.id === second.id && e.message.text === "Bedöm bilden");
    expect((await owner.get(path)).body.messages).toEqual([queue[0], edit.body.message]);
    expect((await owner.patch(url, { text: "För gammal", expectedUpdatedAt })).status).toBe(409);
    expect((await owner.del(url)).status).toBe(400);
    expect((await owner.del(cancelUrl(path, queue[1]))).status).toBe(409);
    const cancel = await owner.del(cancelUrl(path, edit.body.message));
    expect(cancel.body.message).toMatchObject({ id: second.id, files, status: "stopped", runId: null });
    await socket.waitFor(e => e.type === "message.completed" && e.message.id === second.id && e.message.status === "stopped");
    expect((await owner.get(path)).body.messages).toEqual([queue[0]]);
    expect((await owner.get("/bots/" + bot.id)).body.bot.queuedMessages).toBe(1);
    expect((await owner.del(cancelUrl(path, edit.body.message))).status).toBe(409);
    expect(t.script.requests).toHaveLength(0);
    await owner.del(cancelUrl(path, first));
    await socket.waitFor(e => e.type === "bot.updated" && e.bot.id === bot.id && e.bot.queuedMessages === 0);
  } finally { socket.close(); }
});

it("excludes reserved decisions, special messages, other users and other private threads", async () => {
  const { db, bot, path, threadId, send } = await setup();
  const genuine = await send("Min fråga");
  const otherBot = await owner.createBot(t);
  const otherPath = "/bots/" + otherBot.id + "/queued-messages";
  expect((await other.get(path)).status).toBe(403);
  expect((await other.patch(path + "/" + genuine.id, { text: "Fel", expectedUpdatedAt: genuine.updatedAt })).status).toBe(403);
  expect((await other.del(cancelUrl(path, genuine))).status).toBe(403);
  expect((await owner.del(cancelUrl(otherPath, genuine))).status).toBe(409);
  for (const special of ["decision", "otherOwner", "thread", "suggestion", "steered", "noQueue"]) {
    const row = await insertMessageRow(db, { threadId: special === "thread" ? await privateThreadId(db, otherBot.id) : threadId,
      senderType: "user", senderUserId: special === "otherOwner" ? other.user.id : owner.user.id,
      text: "Inte en vanlig väntande fråga", kind: special === "suggestion" ? "suggestion" : "chat", steered: special === "steered" });
    if (special !== "noQueue") await db.insert(runQueue).values({ botId: bot.id, threadId, trigger: "message", messageId: row.id,
      runId: special === "decision" ? randomUUID() : null });
    const expectedUpdatedAt = row.updatedAt.toISOString();
    expect((await owner.patch(path + "/" + row.id, { text: "Fel", expectedUpdatedAt })).status).toBe(409);
    expect((await owner.del(cancelUrl(path, { id: row.id, updatedAt: expectedUpdatedAt }))).status).toBe(409);
  }
  expect((await owner.get(path)).body.messages).toMatchObject([{ id: genuine.id }]);
  expect((await owner.get(otherPath)).body.messages).toEqual([]);
});

it("serializes concurrent edits so only one writer can claim the same version", async () => {
  const { path, send } = await setup();
  const m = await send("Utkast");
  const attempts = await Promise.all(["A", "B"].map(text =>
    owner.patch(path + "/" + m.id, { expectedUpdatedAt: m.updatedAt, text })));
  expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await owner.get(path)).body.messages).toEqual([attempts.find(r => r.status === 200)!.body.message]);
});

it("drains the next DM once after cancellation, even when realtime fails, without reviving cancelled text", async () => {
  const { path, db, send, release } = await setup();
  const m = await send("Aldrig i historiken");
  const next = await send("Ta bara denna fråga", m.id);
  const { realtime, engine } = t.hub.ctx;
  const original = realtime.toUser.bind(realtime);
  vi.spyOn(realtime, "toUser").mockImplementation((userId, event) => {
    if (event.type === "message.completed" && event.message.id === m.id) throw new Error("Offline");
    original(userId, event);
  });
  t.script.push({ text: "Jag tog nästa." });
  await release();
  expect((await owner.del(cancelUrl(path, m))).status).toBe(200);
  await engine.idle();
  expect(t.script.requests).toHaveLength(1);
  expect(JSON.stringify(t.script.requests)).toContain("Ta bara denna fråga");
  expect(JSON.stringify(t.script.requests)).not.toContain("Aldrig i historiken");
  expect((await owner.del(cancelUrl(path, next))).status).toBe(409);
  expect((await db.select().from(messages).where(eq(messages.id, next.id)))[0]!.runId).toBeTruthy();
});

it("binds the exact winning text to a run racing an edit, with no later mutation", async () => {
  const { path, threadId, send, release } = await setup();
  const m = await send("Före ändringen");
  const patch = { text: "Efter ändringen", expectedUpdatedAt: m.updatedAt };
  t.script.push({ text: "Klart." });
  await release();
  const [edited] = await Promise.all([owner.patch(path + "/" + m.id, patch), t.hub.ctx.engine.drain(threadId)]);
  await t.hub.ctx.engine.idle();
  expect([200, 409]).toContain(edited.status);
  expect(t.script.requests).toHaveLength(1);
  const prompt = JSON.stringify(t.script.requests);
  expect(prompt).toContain(edited.status === 200 ? patch.text : "Före ändringen");
  expect(prompt).not.toContain(edited.status === 200 ? "Före ändringen" : patch.text);
  expect((await owner.patch(path + "/" + m.id, patch)).status).toBe(409);
  expect((await owner.get(path)).body.messages).toEqual([]);
});
