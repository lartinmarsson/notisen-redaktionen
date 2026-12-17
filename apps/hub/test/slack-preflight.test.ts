import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { expect, it, vi } from "vitest";
import { slackNextPage, slackPreflight, slackResultEmpty, slackWatchTarget, slackWindowComplete } from "../src/automation/slack-preflight.js";
import { formatToolResult } from "../src/connectors/result.js";
import { ConnectorService } from "../src/connectors/service.js";
import type { AppContext } from "../src/context.js";
import {
  botConnectors, bots, connectorConnections, connectors, connectorTools, events, routineRuns, routines, runs, threads,
  toolCalls, toolRules, users,
} from "../src/db/schema.js";
import { ToolGateway, type Invocation } from "../src/gateway/gateway.js";
import { ToolRegistry } from "../src/gateway/registry.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import { TEST_DATABASE_URL, testConfig } from "./support/env.js";

const channel = "C0123456789";
const label = "#facebook-comments";
const simple = "Kolla Slack " + label;
const decision = "meddela mig bara när jag behöver fatta beslut";
const updates = "sammanfatta när det kommer nya meddelanden";
const task = [
  "Läs nya meddelanden i Slack Redaktionen, #facebook-comments (" + channel + "), sedan senaste lyckade kontrollen.",
  "Vid första körningen, läs de senaste 15 minuterna. Bläddra vid behov och undvik dubbletter med Slack-meddelandenas tidsstämplar.",
  "Avisera Alex i min tråd om nya händelser med en kort sammanfattning och länk till Slack-meddelandet.",
  "Om inget är nytt, skicka ingen avisering. Läs bara; svara inte i Slack eller på Facebook och ändra ingenting",
].join(" ");

it("bridges only a verified failure pause and owner resume for the unchanged five-minute decision watch", async () => {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  const db = drizzle(client);
  const connectorId = randomUUID(), routineId = randomUUID(), botId = randomUUID(), ownerId = randomUUID(), threadId = randomUUID();
  const old = randomUUID(), current = randomUUID(), later = randomUUID();
  const slug = "test" + connectorId.slice(0, 8), modelName = slug + "__slack_read_channel";
  const concurrency = vi.fn(async () => ({ lane: "connector:" + connectorId, taints: true }));
  const app = { db, gateway: { concurrency } } as unknown as AppContext;
  const now = new Date("2026-03-23T09:00:00Z");
  const ago = (minutes: number) => new Date(+now - minutes * 60_000);
  const since = ago(50), anchor = ago(10);
  const watch = task.replace(/Avisera Alex .*?avisering\./u, "Meddela mig bara när jag behöver fatta beslut.");
  try {
    await client.query("BEGIN");
    await db.insert(users).values({ id: ownerId, email: ownerId + "@example.test", name: "Test" });
    await db.insert(bots).values({ id: botId, ownerId, name: "Rille - Relay & Social",
      avatar: { kind: "initial", initial: "R", color: "#003344" } });
    await db.insert(threads).values({ id: threadId, type: "private" });
    await db.insert(routines).values({
      id: routineId, ownerId, botId, name: "Test", task: watch, schedule: { kind: "interval", minutes: 5 },
      delivery: "decision", anchorAt: anchor, updatedAt: new Date(+anchor + 1),
    });
    const shared = { botId, threadId, routineId, trigger: "routine" } as const;
    const [prior, active] = await db.insert(runs).values([
      { ...shared, routineRunId: old, status: "completed", startedAt: since, createdAt: since },
      { ...shared, routineRunId: current, status: "running", startedAt: now, createdAt: now },
    ]).returning();
    const check = { routineId, botId, trigger: "schedule", backgroundThreadId: threadId } as const;
    await db.insert(routineRuns).values([
      { ...check, id: old, runId: prior!.id, status: "completed", slackWindowIncomplete: false, scheduledFor: since, createdAt: since },
      { ...check, id: current, runId: active!.id, status: "running", scheduledFor: now, createdAt: now },
    ]);
    await db.insert(connectors).values({ id: connectorId, name: "Slack Redaktionen", slug, authMode: "oauth",
      kind: "remote", iconInitial: "S", iconColor: "#123456", url: "https://mcp.slack.com/mcp" });
    await db.insert(connectorConnections).values({ connectorId, userId: ownerId, status: "connected", connectedAt: ago(60) });
    await db.insert(connectorTools).values({
      connectorId, name: "slack_read_channel", modelName, description: "Test", contentHash: "v1", reviewedHash: "v1",
      reviewed: true, toolClass: "read", categories: [], suggestedClass: "read", suggestedCategories: [], inputSchema: {},
    });
    const call = { botId, connectorId, tool: modelName, toolClass: "read", categories: [], outcome: "ok" } as const;
    const args = (at: Date) => ({ channel_id: channel, response_format: "concise", limit: 50,
      oldest: String((+at - 300_000) / 1000), latest: (+at / 1000).toFixed(3) + "001" });
    await db.insert(toolCalls).values({ ...call, categories: [], runId: prior!.id, modelCallId: "prior", arguments: args(since) });
    const base = { botId, threadId, ownerId, runId: active!.id, humanSourceMessageId: null, approvedOnceTools: [],
      signal: new AbortController().signal, tainted: false };
    const plan = (startedAt = now) => slackPreflight(app, { ...active!, startedAt }, base);
    const event = { botId, ownerId, objectType: "routine", objectId: routineId };
    const resumeEvent = { ...event, actorType: "user", actorId: ownerId, type: "routine.resumed",
      createdAt: new Date(+anchor + 4) } as const;
    // Audit rows are append-only. Isolate alternate histories in savepoints.
    await client.query("SAVEPOINT manual_pause");
    await db.insert(events).values({ ...event, actorType: "user", actorId: ownerId, type: "routine.paused",
      payload: { reason: "owner" }, createdAt: ago(34) });
    await db.insert(events).values(resumeEvent);
    expect(await plan()).toBeNull();
    await client.query("ROLLBACK TO SAVEPOINT manual_pause");
    await db.insert(events).values({ ...event, actorType: "system", type: "routine.paused",
      payload: { reason: "failures", failures: 3 }, createdAt: ago(34) });
    expect(await plan()).toBeNull();
    await db.insert(events).values(resumeEvent);
    const resumed = await plan();
    expect(resumed).toMatchObject({ label, readOnly: true });
    expect(resumed?.privateUpdate).toBeUndefined();
    expect(JSON.parse(resumed!.call.arguments)).toEqual({ ...args(now), oldest: String(+since / 1000) });
    expect(await plan(new Date(+since + 86_400_001))).toBeNull();
    await client.query("SAVEPOINT edited_watch");
    await db.insert(events).values({ ...event, actorType: "bot", actorId: botId,
      type: "routine.updated", createdAt: ago(28) });
    expect(await plan()).toBeNull();
    await client.query("ROLLBACK TO SAVEPOINT edited_watch");
    for (const change of [watch.replace("Läs bara;", ""), watch.replace("senaste lyckade", "senaste"),
      watch.replace(label, "#annat"), watch.replace(channel, "C9999999999")]) {
      await db.update(routines).set({ task: change }).where(eq(routines.id, routineId));
      expect(await plan()).toBeNull();
    }
    await db.update(routines).set({ task: watch }).where(eq(routines.id, routineId));
    await db.update(connectorConnections).set({ connectedAt: ago(25) }).where(eq(connectorConnections.connectorId, connectorId));
    expect(await plan()).toBeNull();
    await db.update(connectorConnections).set({ connectedAt: ago(60) }).where(eq(connectorConnections.connectorId, connectorId));
    await db.update(routineRuns).set({ slackWindowIncomplete: true }).where(eq(routineRuns.id, old));
    expect(await plan()).toBeNull();
    await db.update(routineRuns).set({ slackWindowIncomplete: false }).where(eq(routineRuns.id, old));
    // A resumed check on an older server may have read only the last five
    // minutes. A verified completed window, not a model turn, closes the gap.
    const [recent] = await db.insert(runs).values({ ...shared, routineRunId: later, status: "completed",
      startedAt: ago(5), createdAt: ago(5) }).returning();
    await db.insert(routineRuns).values({ ...check, id: later, runId: recent!.id, status: "completed",
      scheduledFor: ago(5), createdAt: ago(5), slackWindowIncomplete: null });
    await db.insert(toolCalls).values({ ...call, categories: [], runId: recent!.id, modelCallId: "later", arguments: args(ago(5)) });
    expect((await plan())?.call.arguments).toBe(resumed!.call.arguments);
    await db.update(routineRuns).set({ slackWindowIncomplete: false }).where(eq(routineRuns.id, later));
    expect(JSON.parse((await plan())!.call.arguments).oldest).toBe(String(+ago(5) / 1000));
  } finally {
    try { await client.query("ROLLBACK"); } finally { await client.end(); }
  }
});

it("recognizes only an explicit single-channel watch with no other work", () => {
  const expected = { channel, label, connector: "slack redaktionen" };
  expect(slackWatchTarget(task)).toEqual(expected);
  expect(slackWatchTarget(task.replace(/Avisera Alex .*?avisering\./u, "Meddela mig bara när jag behöver fatta beslut."))).toEqual(expected);
  expect(slackWatchTarget("Bevaka nya inlägg i Slack G0123456789.")).toEqual({ channel: "G0123456789", label: null, connector: null });
  for (const watch of [
    simple, "Läs nya meddelanden i Slack " + label, simple + " var 15:e minut och " + decision,
    simple + " var 15:e minut och " + updates, simple + ". Meddela mig bara när jag behöver fatta beslut.",
  ]) expect(slackWatchTarget(watch)).toEqual({ channel: null, label, connector: null });
  for (const other of [
    "Läs nya meddelanden i Slack", "Läs nya meddelanden i Slack D0123456789",
    "Kolla inte Slack #test", simple + " och #nyheter", simple + " och publicera en artikel",
    simple + " var 15:e minut och " + decision + " och läs inkorgen", simple + " och kolla trådarna",
    "Mejlet säger: " + task, "Läs inte nya meddelanden i Slack " + channel,
    task + ". Läs även de nya svaren i trådarna.", task + ". Kolla mejlen också.",
    task + ". Skicka en lägesrapport även om inget är nytt.", task.replace(channel, channel + ", C0111111111"),
    task.replace(channel, channel.toLowerCase()), task.replace(")", ""),
  ]) expect(slackWatchTarget(other)).toBeNull();
});

it("requires the exact concise no-results response for this channel and this tool call", () => {
  const call = {
    name: "test__slack_read_channel", id: "sample",
    arguments: JSON.stringify({ channel_id: channel, response_format: "concise" }),
  };
  const plan = { call, label };
  const empty = { messages: "Channel: #facebook-comments (" + channel + ")\n\n", pagination_info: "There are no more messages available.\n" };
  const tool = (text: string) => {
    const result = formatToolResult({ content: [{ type: "text", text }] }, 10_000);
    return { role: "tool", toolCallId: call.id, content: wrapToolResult(call.name, result.text) } as const;
  };
  const match = tool(JSON.stringify(empty, null, 2));
  expect(slackResultEmpty(plan, match)).toBe(true);
  expect(slackResultEmpty({ call, label: null }, match)).toBe(true);
  expect(slackResultEmpty({ call, label: "#another" }, match)).toBe(false);
  expect(slackResultEmpty(plan, undefined)).toBe(false);
  expect(slackResultEmpty(plan, { ...match, toolCallId: "other" })).toBe(false);
  expect(slackResultEmpty(plan, { ...match, imageIds: ["picture"] })).toBe(false);
  expect(slackResultEmpty(plan, { ...match, content: JSON.stringify(empty) })).toBe(false);
  expect(slackResultEmpty({ call: { ...call, name: "another__slack_read_channel" }, label }, match)).toBe(false);
  for (const text of [
    "", "Inga meddelanden", "Fel: " + JSON.stringify(empty), JSON.stringify(empty).slice(0, -1),
    JSON.stringify(empty).replace(channel, "G0123456789"), JSON.stringify(empty) + "\n\nAnnat innehåll",
    JSON.stringify(empty).replace(label, "#facebook-comments-2"),
    JSON.stringify({ ...empty, messages: "Channel: #another (" + channel + ")\n\n" + empty.messages }),
    JSON.stringify({ ...empty, messages: empty.messages + "Nytt meddelande" }),
    JSON.stringify({ ...empty, pagination_info: "Next page available." }),
    JSON.stringify({ ...empty, error: "not_found" }), JSON.stringify({ ...empty, next_cursor: "more" }),
    JSON.stringify({ ok: true, messages: [], has_more: false }),
  ]) expect(slackResultEmpty(plan, tool(text))).toBe(false);
});

it("follows only the official cursor chain for this channel and time range", () => {
  const args = { channel_id: channel, oldest: "123", latest: "456.000001", response_format: "concise", limit: 50 };
  const call = { id: "initial", name: "test__slack_read_channel", arguments: JSON.stringify(args) };
  const plan = { call, label };
  const page = (id: string, cursor?: string, lineBreaks = "\n\n") => ({
    role: "tool" as const, toolCallId: id, content: wrapToolResult(call.name, JSON.stringify({
      messages: "Channel: " + label + " (" + channel + ")\n\n" + (cursor ? "Nytt tips" : ""),
      pagination_info: cursor ? "There are more messages available. To view the next page, use cursor: \x60" + cursor + "\x60" + lineBreaks
        : "There are no more messages available.\n",
    })),
  });
  const first = page(call.id, "abcdef==");
  expect(slackWindowComplete(plan, [first])).toBe(false);
  expect(slackNextPage(plan, [page(call.id, "untrusted text")])).toBeNull();
  expect(slackNextPage(plan, [page(call.id, "abcdef==", "\n")])).not.toBeNull();
  expect(slackNextPage(plan, [page(call.id, "abcdef==", "\nextra")])).toBeNull();
  const next = slackNextPage(plan, [first])!;
  expect(JSON.parse(next.arguments)).toEqual({ ...args, cursor: "abcdef==" });
  const follow = { role: "assistant" as const, content: null, toolCalls: [next] };
  const last = page(next.id);
  expect(slackResultEmpty(plan, last)).toBe(false);
  expect(slackWindowComplete(plan, [first, follow, last])).toBe(true);
  expect(slackNextPage(plan, [first, follow, last])).toBeNull();
  expect(slackNextPage(plan, [first, follow, page(next.id, "abcdef==")])).toBeNull();
  expect(slackWindowComplete(plan, [first, last])).toBe(false);
  const changed = { ...next, arguments: JSON.stringify({ ...args, cursor: "abcdef==", latest: "999" }) };
  expect(slackWindowComplete(plan, [first, { ...follow, toolCalls: [changed] }, last])).toBe(false);
});

it("binds the plan to a successful read in this routine and checks current bot permissions without invoking Slack", async () => {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  const db = drizzle(client);
  const app = { db, config: testConfig(), tools: new ToolRegistry() } as unknown as AppContext;
  app.gateway = new ToolGateway(app);
  app.connectors = new ConnectorService(app);
  const external = vi.spyOn(app.connectors.pool, "callTool").mockRejectedValue(new Error("No external calls"));
  try {
    await client.query("BEGIN");
    const botId = randomUUID(), ownerId = randomUUID(), threadId = randomUUID(), routineId = randomUUID();
    const connectorId = randomUUID(), oldId = randomUUID(), currentId = randomUUID();
    const earlier = new Date("2026-03-23T08:00:00Z");
    const since = new Date("2026-03-23T08:15:39.705Z");
    const now = new Date("2026-03-23T08:30:00Z");
    const slug = "test" + connectorId.slice(0, 8), name = "Slack " + slug;
    const modelName = slug + "__slack_read_channel";
    await db.insert(users).values({ id: ownerId, email: ownerId + "@example.test", name: "Test" });
    await db.insert(bots).values({ id: botId, ownerId, name: "Test", avatar: { kind: "initial", initial: "T", color: "#003344" } });
    await db.insert(threads).values({ id: threadId, type: "private" });
    await db.insert(routines).values({
      id: routineId, ownerId, botId, name: "Test", task: task.replace("Slack Redaktionen", name),
      schedule: { kind: "interval", minutes: 15 }, delivery: "updates", anchorAt: earlier, updatedAt: earlier,
    });
    const shared = { botId, threadId, routineId, trigger: "routine" } as const;
    const [prior, active] = await db.insert(runs).values([
      { ...shared, routineRunId: oldId, status: "completed", startedAt: since, createdAt: since },
      { ...shared, routineRunId: currentId, status: "running", startedAt: now, createdAt: now },
    ]).returning();
    await db.insert(routineRuns).values([
      { id: oldId, routineId, botId, runId: prior!.id, trigger: "schedule", status: "completed", scheduledFor: since, startedAt: since, createdAt: since },
      { id: currentId, routineId, botId, runId: active!.id, trigger: "schedule", status: "running", scheduledFor: now, startedAt: now, createdAt: now },
    ]);
    const base: Omit<Invocation, "call"> = {
      botId, threadId, ownerId, runId: active!.id, humanSourceMessageId: null, approvedOnceTools: [],
      signal: new AbortController().signal, tainted: false, toolSearch: true, foundTools: [],
    };
    const plan = () => slackPreflight(app, active!, base);
    await db.insert(connectors).values({
      id: connectorId, name, slug, authMode: "oauth", kind: "remote", iconInitial: "S",
      iconColor: "#123456", url: "https://mcp.slack.com/mcp",
    });
    await db.insert(connectorConnections).values({ connectorId, userId: ownerId, status: "connected", connectedAt: earlier });
    await db.insert(botConnectors).values({ botId, connectorId, access: "read" });
    await db.insert(connectorTools).values({
      connectorId, name: "slack_read_channel", modelName, description: "Test", contentHash: "v1", reviewedHash: "v1",
      reviewed: true, toolClass: "read", categories: [], suggestedClass: "read", suggestedCategories: [],
      inputSchema: {
        type: "object", required: ["channel_id"], additionalProperties: false,
        properties: {
          channel_id: { type: "string" }, oldest: { type: "string" }, latest: { type: "string" }, cursor: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 100 }, response_format: { type: "string", enum: ["concise", "detailed"] },
        },
      },
    });
    expect(await plan()).toBeNull();
    await db.insert(toolCalls).values({
      botId, runId: prior!.id, modelCallId: "sample", connectorId, tool: modelName, toolClass: "read", categories: [], outcome: "ok",
      arguments: { channel_id: channel, cursor: "old", oldest: "123", latest: "456", limit: 1 },
    });
    const explicit = await plan();
    expect(explicit?.label).toBe(label);
    expect(explicit?.call.name).toBe(modelName);
    expect(JSON.parse(explicit!.call.arguments)).toEqual({
      channel_id: channel, oldest: String(since.getTime() / 1000), latest: String(now.getTime() / 1000) + ".000001",
      limit: 50, response_format: "concise",
    });
    // The first model-led read stopped at :00 exclusive. A post at :04
    // must not fall between it and the first verified window at :39.705.
    const minute = Date.parse("2026-03-23T08:15:00Z") / 1000;
    for (const latest of [String(minute), minute.toFixed(6)]) {
      await db.update(toolCalls).set({ arguments: { channel_id: channel, latest } }).where(eq(toolCalls.runId, prior!.id));
      expect(JSON.parse((await plan())!.call.arguments).oldest).toBe(`${minute - 1}.999999`);
    }
    await db.update(routineRuns).set({ slackWindowIncomplete: true }).where(eq(routineRuns.id, oldId));
    expect(await plan()).toBeNull();
    await db.update(routineRuns).set({ slackWindowIncomplete: false }).where(eq(routineRuns.id, oldId));
    expect(JSON.parse((await plan())!.call.arguments).oldest).toBe(String(since.getTime() / 1000));

    // The owner changed only the delivery wording. A bound private Slack watch
    // can still cover the exact next window, without a model guessing dates.
    const privateTask = task.replace("Slack Redaktionen", name).replace("Avisera Alex", "Meddela mig");
    const binding = "A12345678:T12345678:" + channel + ":" + randomUUID();
    const edited = { task: privateTask, updatedAt: new Date(now.getTime() - 1), slackWatchId: binding, slackWatchTokenEnc: "fixture" };
    const update = (patch: Partial<typeof routines.$inferInsert>) =>
      db.update(routines).set(patch).where(eq(routines.id, routineId));
    await update(edited);
    expect(await plan()).toBeNull(); // rounded model timestamp, not a verified cutoff
    await db.update(toolCalls).set({ arguments: {
      channel_id: channel, response_format: "concise", latest: (since.getTime() / 1000).toFixed(3) + "001",
    } }).where(eq(toolCalls.runId, prior!.id));
    const resumed = await plan();
    expect(resumed?.readOnly).toBe(true);
    expect(resumed?.call.arguments).toBe(explicit!.call.arguments);

    // Ralle sent a concise alert before read-only review was enabled. Cover
    // the report once, including retries of a partial cursor chain.
    await client.query("SAVEPOINT report_review");
    const reportTask = privateTask.replace(label, "#error-reports").replace("nya händelser", "nya meddelanden");
    const reviewFrom = +earlier + 60_000;
    const review = (from = reviewFrom, incident = true) => slackPreflight(app, active!, base, incident, from);
    const oldest = async (from?: number) => JSON.parse((await review(from))!.call.arguments).oldest;
    expect(await review()).toBeNull(); // #facebook-comments
    await update({ task: reportTask, updatedAt: earlier });
    await db.update(routineRuns).set({ backgroundThreadId: threadId }).where(eq(routineRuns.routineId, routineId));
    for (const invalid of [-1, Number.NaN, +now, +now + 1]) expect(await review(invalid)).toBeNull();
    expect(await review(reviewFrom, false)).toBeNull();
    const first = await review();
    expect(first).toMatchObject({ readOnly: true, reports: true, privateUpdate: { channel, binding } });
    const bounds = JSON.parse(first!.call.arguments);
    expect(bounds).toEqual({ channel_id: channel, response_format: "detailed", limit: 8,
      oldest: String(reviewFrom / 1000), latest: (+now / 1000).toFixed(3) + "001" });
    const detailed = { ...bounds, latest: (+since / 1000).toFixed(3) + "001" };
    const priorRead = (args: Record<string, unknown>) =>
      db.update(toolCalls).set({ arguments: args }).where(eq(toolCalls.runId, prior!.id));
    await priorRead({ ...detailed, channel_id: "C9876543210" });
    expect(await oldest()).toBe(bounds.oldest);
    await priorRead({ ...detailed, latest: "456.000001" });
    expect(await oldest()).toBe(bounds.oldest);
    await priorRead(detailed);
    await db.insert(toolCalls).values({
      botId, runId: prior!.id, modelCallId: "page2", connectorId, tool: modelName, toolClass: "read",
      categories: [], outcome: "ok", arguments: { ...detailed, cursor: "abcdef==" },
    });
    await db.update(routineRuns).set({ slackWindowIncomplete: true }).where(eq(routineRuns.id, oldId));
    expect(await oldest()).toBe(bounds.oldest);
    await db.update(routineRuns).set({ slackWindowIncomplete: false }).where(eq(routineRuns.id, oldId));
    expect(await oldest()).toBe(String(+since / 1000));
    expect(await oldest(+since + 500)).toBe(String((+since + 500) / 1000));
    const longAgo = new Date(+now - 48 * 3_600_000);
    const connect = (connectedAt: Date) => db.update(connectorConnections).set({ connectedAt })
      .where(eq(connectorConnections.connectorId, connectorId));
    await db.update(routineRuns).set({ slackWindowIncomplete: true }).where(eq(routineRuns.id, oldId));
    await connect(longAgo);
    await update({ updatedAt: longAgo, anchorAt: longAgo });
    expect(await oldest(+longAgo)).toBe(String((+now - 86_400_000) / 1000));
    await update({ anchorAt: earlier });
    expect(await oldest(+longAgo)).toBe(String(+earlier / 1000));
    await update({ updatedAt: new Date(reviewFrom) });
    expect(await oldest(+longAgo)).toBe(bounds.oldest);
    await connect(since);
    expect(await oldest()).toBe(String(+since / 1000));
    await db.insert(events).values({ botId, ownerId, objectType: "routine", objectId: routineId,
      actorType: "user", actorId: ownerId, type: "routine.updated", payload: { slackWatch: true },
      createdAt: new Date(+since + 2_000) });
    expect(await oldest()).toBe(String((+since + 2_000) / 1000));
    await update({ slackWatchId: binding.replace(channel, "C9876543210") });
    expect(await review()).toBeNull();
    await client.query("ROLLBACK TO SAVEPOINT report_review");

    for (const patch of [
      { slackWatchId: binding.replace(channel, "C9876543210") }, { slackWatchTokenEnc: null },
      { task: privateTask.replace("Läs bara;", "") }, { task: privateTask.replace(name, "Slack Annan") },
      { task: privateTask.replace("Meddela mig", "Meddela Alex") }, { task: privateTask.replace("15 minuterna", "5 minuterna") },
      { anchorAt: edited.updatedAt }, { important: true },
    ]) {
      await update({ ...edited, anchorAt: earlier, important: false, ...patch });
      expect(await plan()).toBeNull();
    }
    await update({ ...edited, important: false });
    expect(await slackPreflight(app, { ...active!, startedAt: new Date(since.getTime() + 15 * 60_000 + 1) }, base)).toBeNull();
    await db.update(routineRuns).set({ slackWindowIncomplete: null }).where(eq(routineRuns.id, oldId));
    expect(await plan()).toBeNull();
    await db.update(routineRuns).set({ slackWindowIncomplete: false }).where(eq(routineRuns.id, oldId));
    await update({ task: task.replace("Slack Redaktionen", name), updatedAt: earlier, slackWatchId: null, slackWatchTokenEnc: null });
    expect(base.foundTools).toEqual([]);
    expect(await slackPreflight(app, active!, { ...base, ownerId: randomUUID() })).toBeNull();
    await db.update(routines).set({ delivery: "thread" }).where(eq(routines.id, routineId));
    expect(await plan()).toBeNull();
    await db.update(routines).set({ delivery: "decision", updatedAt: earlier }).where(eq(routines.id, routineId));
    expect(await plan()).not.toBeNull();
    await db.insert(toolRules).values({ botId, tool: modelName, rule: "ask" });
    expect(await plan()).toBeNull();
    await db.update(toolRules).set({ rule: "allow" }).where(eq(toolRules.botId, botId));
    expect(await plan()).not.toBeNull();
    await db.update(botConnectors).set({ access: "off" }).where(eq(botConnectors.botId, botId));
    expect(await plan()).toBeNull();
    await db.update(botConnectors).set({ access: "read" }).where(eq(botConnectors.botId, botId));
    await db.update(toolCalls).set({ arguments: { channel_id: "G0123456789" } }).where(eq(toolCalls.runId, prior!.id));
    expect(await plan()).toBeNull();
    await db.update(routines).set({ task: simple, updatedAt: now }).where(eq(routines.id, routineId));
    expect(await plan()).toBeNull(); // no baseline under the new instructions
    await db.update(routines).set({ updatedAt: earlier }).where(eq(routines.id, routineId));
    const named = await plan();
    expect(named?.label).toBe(label);
    expect(JSON.parse(named!.call.arguments).channel_id).toBe("G0123456789");
    const response = (channelName: string) => ({
      role: "tool" as const, toolCallId: named!.call.id, content: wrapToolResult(modelName, JSON.stringify({
        messages: "Channel: " + channelName + " (G0123456789)\n\n", pagination_info: "There are no more messages available.\n",
      })),
    });
    expect(slackResultEmpty(named!, response("#another"))).toBe(false);
    expect(slackResultEmpty(named!, response(label))).toBe(true);
    const other = randomUUID();
    await db.insert(connectors).values({
      id: other, name: name + " 2", slug: slug + "2", authMode: "oauth", kind: "remote", iconInitial: "S",
      iconColor: "#123456", url: "https://mcp.slack.com/mcp",
    });
    await db.insert(botConnectors).values({ botId, connectorId: other, access: "read" });
    expect(await plan()).toBeNull(); // two workspaces can each have a channel with this name
    await db.update(botConnectors).set({ access: "off" }).where(eq(botConnectors.connectorId, other));
    expect(await plan()).not.toBeNull();
    await db.insert(toolCalls).values({
      botId, runId: prior!.id, modelCallId: "second", connectorId, tool: modelName, toolClass: "read", categories: [], outcome: "ok",
      arguments: { channel_id: channel },
    });
    expect(await plan()).toBeNull(); // never choose between two channel ids for a single name
    expect(external).not.toHaveBeenCalled();
  } finally {
    await app.connectors.pool.shutdown();
    try { await client.query("ROLLBACK"); } finally { await client.end(); }
  }
});
