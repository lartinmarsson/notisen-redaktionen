import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { botConnectors, connectorConnections, connectors, messages, routines, runs, toolCalls } from "../src/db/schema.js";
import { encryptSecret, sha256 } from "../src/lib/crypto.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const endpoint = "https://leif.srv1589190.hstgr.cloud/mcp";
const catalog: Tool[] = Array.from({ length: 10 }, (_, i) => ({
  name: "lookup_" + i, description: "Search source " + i,
  inputSchema: { type: "object" }, annotations: { readOnlyHint: true },
}));
const original = catalog.slice(0, 7);
let t: TestHub;
let admin: Client;
let createdId: string | undefined;

beforeAll(async () => {
  t = await startHub();
  admin = await t.login("Martin");
});

afterEach(async () => {
  try {
    if (createdId) await t.hub.ctx.db.delete(connectors).where(eq(connectors.id, createdId));
  } finally {
    createdId = undefined;
    vi.restoreAllMocks();
  }
});
afterAll(() => t.close());

// Seed the exact address without DNS, and stub MCP before any connection. The initial sync and
// approval go through the same authenticated admin routes as the real seven-tool installation.
async function setup() {
  const { db, connectors: service, config, realtime } = t.hub.ctx;
  const list = vi.spyOn(service.pool, "listTools").mockResolvedValue(original);
  const [row] = await db.insert(connectors).values({
    slug: "leif", name: "Leif", iconInitial: "L", iconColor: "#123456", kind: "remote",
    url: endpoint, authMode: "user_secret", createdBy: admin.user.id,
  }).returning();
  const id = row!.id;
  createdId = id;
  // A second connected account must never substitute for the creator.
  const member = t.users.Fredrik!.id;
  await db.insert(connectorConnections).values([admin.user.id, member].map(userId => ({
    connectorId: id, userId, status: "connected" as const, connectedAt: new Date(),
    secretEnc: encryptSecret("test-only-" + userId, config.secretsKey),
  })));
  expect((await admin.post("/admin/connectors/" + id + "/sync")).status).toBe(200);
  expect((await admin.post("/admin/connectors/" + id + "/tools/accept")).body.reviewed).toBe(7);
  list.mockClear().mockResolvedValue(catalog);
  const push = vi.spyOn(realtime, "toAll");
  const discover = () => service.discoverLeifTools();
  const tools = () => service.listTools(id);
  const connection = () => db.select().from(connectorConnections)
    .where(eq(connectorConnections.connectorId, id)).orderBy(connectorConnections.userId);
  const update = (patch: Partial<typeof connectors.$inferInsert>) =>
    db.update(connectors).set(patch).where(eq(connectors.id, id));
  const owner = (patch: Partial<typeof connectorConnections.$inferInsert>) =>
    db.update(connectorConnections).set(patch).where(and(
      eq(connectorConnections.connectorId, id), eq(connectorConnections.userId, admin.user.id),
    ));
  return { id, service, member, list, push, discover, tools, connection, update, owner };
}

it.each(["complete", "interrupt"] as const)("separates private Leif requests from a news watch (%s)", async mode => {
  const { id, service, list, discover } = await setup();
  const { db, engine } = t.hub.ctx;
  const bot = await admin.createBot(t, { selfCheck: "off", toolLoading: "search" });
  expect((await admin.patch("/bots/" + bot.id, { autonomy: "free" })).body.bot.autonomy).toBe("free");
  const task = "Bevaka världsnyheter";
  const routineId = randomUUID();
  const source = { name: "sources", description: "Leifs bevakade källor",
    inputSchema: { type: "object" as const, properties: { q: { type: "string" } } } };
  list.mockResolvedValue([...original, source]);
  await discover();
  expect((await admin.post("/admin/connectors/" + id + "/tools/accept")).body.reviewed).toBe(1);
  await db.insert(botConnectors).values({ botId: bot.id, connectorId: id, access: "read_write", writeRule: "ask" });
  const listed = await service.toolByModelName("leif__sources");
  expect(listed).toMatchObject({ reviewed: true, toolClass: "write", categories: ["send_external"] });
  expect(await t.hub.ctx.gateway.effectiveRule(bot.id, listed!)).toMatchObject({ rule: "allow", enabled: true });
  await db.insert(routines).values({ id: routineId, name: task, task, ownerId: admin.user.id, botId: bot.id,
    delivery: "decision", schedule: { kind: "interval", minutes: 60 }, anchorAt: new Date(),
    newsMandate: { version: 1, sourceBotId: bot.id, ownerId: admin.user.id, targetBotId: randomUUID(),
      taskHash: sha256(task), category: "varlden", routineId, since: Date.now() - 5000,
      riksConnectorId: randomUUID(), leifConnectorId: id, allowFollowups: false, grants: {} } });
  const remote = vi.spyOn(service.pool, "callTool").mockResolvedValue({
    content: [{ type: "text", text: "Digg är pausad." }],
  });
  t.script.reset();
  t.script.push({ text: "TYST" }, { toolCalls: [{ name: "leif__sources", args: { q: "digg" } }] },
    { text: "Digg är pausad." });
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const stream = t.script.streamTurn.bind(t.script);
  const deferred = vi.spyOn(t.script, "streamTurn").mockImplementationOnce(async req => {
    await gate;
    return stream(req);
  });
  try {
    expect((await admin.post("/routines/" + routineId + "/run")).status).toBeLessThan(300);
    await vi.waitFor(() => expect(deferred).toHaveBeenCalled(), { timeout: 5000 });
    const first = await admin.send(bot.id, "Nu!");
    const second = await admin.send(bot.id, "Lagt till dom nu. Lista Digg i Leif.");
    expect(first).toMatchObject({ runId: null, steered: false });
    expect(second).toMatchObject({ runId: null, steered: false });
    await engine.drainAll();
    expect(remote).not.toHaveBeenCalled();
    if (mode === "interrupt") {
      const interrupt = await admin.send(bot.id, "Stopp!");
      expect(interrupt.steered).toBe(true);
      t.script.reset();
      t.script.push({ text: "Stoppat." }, { text: "Stoppat." });
      release();
      await engine.idle();
      await engine.drainAll();
      await engine.idle();
      expect(await db.select().from(runs).where(eq(runs.botId, bot.id))).toHaveLength(1);
      expect(remote).not.toHaveBeenCalled();
      return;
    }
    release();
    await engine.idle();
    const rows = await db.select().from(runs).where(eq(runs.botId, bot.id)).orderBy(runs.createdAt);
    expect(rows).toMatchObject([{ trigger: "routine", status: "completed" },
      { trigger: "message", status: "completed", routineId: null, triggerMessageId: first.messageId }]);
    const chat = await db.select().from(messages).where(eq(messages.runId, rows[1]!.id)).orderBy(messages.createdAt);
    expect(chat.filter(m => m.senderType === "user").map(m => m.id)).toEqual([first.messageId, second.messageId]);
    expect(t.script.requests[1]!.filter(m => m.role === "user").map(m => m.content)).toEqual([
      expect.stringContaining("Nu!"), expect.stringContaining("Lagt till dom nu.")]);
    expect(await db.select().from(toolCalls).where(eq(toolCalls.botId, bot.id)))
      .toMatchObject([{ tool: "leif__sources", outcome: "ok", runId: rows[1]!.id }]);
    expect(remote).toHaveBeenCalledTimes(1);
    expect(t.script.offered[1]).toContain("search_tools");
    expect(t.script.offered[1]).not.toContain("leif__sources");
    expect(t.script.offered[2]).toContain("leif__sources");
    expect(remote).toHaveBeenCalledWith(id, admin.user.id, "sources", { q: "digg" }, expect.anything());
  } finally {
    release();
    await engine.idle();
    await db.delete(routines).where(eq(routines.id, routineId));
  }
});

it.each(["changed", "blocked", "disconnected"] as const)("never loads %s tools by name alone in free mode", async mode => {
  const { id, service, list, discover } = await setup();
  const bot = await admin.createBot(t, { selfCheck: "off", toolLoading: "search" });
  await admin.patch("/bots/" + bot.id, { autonomy: "free" });
  await t.hub.ctx.db.insert(botConnectors).values({ botId: bot.id, connectorId: id, access: "read_write" });
  const name = "leif__lookup_0";
  if (mode === "changed") {
    list.mockResolvedValue(original.map((tool, i) => i ? tool : { ...tool, description: "New behavior" }));
    await discover();
  } else if (mode === "blocked") {
    expect((await admin.put("/bots/" + bot.id + "/tools/" + name, { rule: "block" })).status).toBe(200);
  } else {
    await t.hub.ctx.db.delete(connectorConnections).where(eq(connectorConnections.connectorId, id));
  }
  const remote = vi.spyOn(service.pool, "callTool").mockResolvedValue({ content: [] });
  t.script.reset();
  t.script.push({ toolCalls: [{ name, args: {} }] }, { text: "Ingen ändring." });
  const { runId } = await admin.send(bot.id, "Kontrollera källan i Leif.");
  await t.hub.ctx.engine.idle();
  expect(remote).not.toHaveBeenCalled();
  const [call] = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId!));
  expect(["refused", "error"]).toContain(call?.outcome);
});

it("shares one passive discovery, preserves seven reviews and exposes three new tools for review", async () => {
  const { id, service, list, push, discover, tools } = await setup();
  const before = await tools();
  await Promise.all([discover(), discover(), discover()]);
  expect(list).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledWith(id, admin.user.id, { passive: true });
  const result = await tools();
  expect(result).toHaveLength(10);
  expect(result.filter(tool => tool.reviewed)).toEqual(before);
  const pending = result.filter(tool => !tool.reviewed);
  expect(pending.map(tool => tool.name)).toEqual(catalog.slice(7).map(tool => tool.name));
  expect(pending.every(tool => tool.available && !tool.reviewedBy && !tool.reviewedAt)).toBe(true);
  expect(pending.every(tool => tool.effectiveClass === "write" && tool.effectiveCategories.includes("send_external"))).toBe(true);
  expect(await service.toAdmin(await service.load(id))).toMatchObject({ toolCount: 10, unreviewedCount: 3 });
  const event = { type: "connector.changed", connectorId: id, deleted: false };
  expect(push).toHaveBeenCalledWith(event);

  // The next check is not skipped, but an identical catalog must not refresh everyone's UI.
  push.mockClear();
  await discover();
  expect(list).toHaveBeenCalledTimes(2);
  expect(push).not.toHaveBeenCalledWith(event);
  expect(await tools()).toEqual(result);
});

it("resets only the review whose definition changed", async () => {
  const { list, discover, tools } = await setup();
  const before = await tools();
  list.mockResolvedValue(original.map((tool, i) => i ? tool : { ...tool, description: "Search a different source" }));
  await discover();
  const after = await tools();
  expect(after[0]).toMatchObject({ name: "lookup_0", reviewed: false, reviewedBy: null, changedSinceReview: true });
  expect(after.slice(1)).toEqual(before.slice(1));
});

it("does not restore an old approval when an admin-retired tool reappears unchanged", async () => {
  const { id, list, discover, tools } = await setup();
  list.mockResolvedValueOnce(original.slice(1)).mockResolvedValueOnce(original);
  expect((await admin.post("/admin/connectors/" + id + "/sync")).body.removed).toEqual(["lookup_0"]);
  const before = await tools();
  expect(before[0]).toMatchObject({ name: "lookup_0", available: false });
  await discover();
  const after = await tools();
  expect(after[0]).toMatchObject({ name: "lookup_0", available: true, reviewed: false, reviewedBy: null, reviewedAt: null });
  expect(after.slice(1)).toEqual(before.slice(1));
});

it("does not discover on disabled, unrelated or personally disconnected accounts", async () => {
  const { update, owner, member, discover, list } = await setup();
  await update({ enabled: false });
  await discover();
  await update({ enabled: true, url: endpoint + "?redirect=1" });
  await discover();
  await update({ url: endpoint, slug: "notleif" });
  await discover();
  await update({ slug: "leif", authMode: "shared_secret" });
  await discover();
  await update({ authMode: "user_secret", kind: "command" });
  await discover();
  await update({ kind: "remote", createdBy: member });
  await discover();
  await update({ createdBy: admin.user.id });
  await owner({ status: "needs_auth" });
  await discover();
  await owner({ status: "connected", secretEnc: null });
  await discover();
  expect(list).not.toHaveBeenCalled();
});

it("does not bootstrap discovery until the initial sync has succeeded", async () => {
  const { update, discover, list } = await setup();
  await update({ lastSyncAt: null });
  await discover();
  expect(list).not.toHaveBeenCalled();
});

it("keeps the catalog and both accounts intact on an outage or incomplete list, then recovers", async () => {
  const { list, discover, connection, tools } = await setup();
  const before = await tools();
  const accounts = await connection();
  list.mockRejectedValueOnce(new Error("MCP unavailable")).mockResolvedValueOnce(catalog.slice(1));
  for (let i = 0; i < 2; i++) {
    await discover();
    expect(await tools()).toEqual(before);
    expect(await connection()).toEqual(accounts);
  }
  await discover();
  expect(list).toHaveBeenCalledTimes(3);
  expect(await tools()).toHaveLength(10);
});

it.each(["configuration", "newer sync", "disconnection", "rotated key", "creator"] as const)(
  "discards a late catalog after a change to %s during discovery", async change => {
    const { update, owner, member, list, discover, tools } = await setup();
    const before = await tools();
    list.mockImplementationOnce(async () => {
      if (change === "configuration") await update({ configVersion: 2 });
      if (change === "newer sync") await update({ lastSyncAt: new Date(Date.now() + 1_000) });
      if (change === "disconnection") await owner({ status: "needs_auth" });
      if (change === "rotated key") await owner({ secretEnc: encryptSecret("new-test-key", t.hub.ctx.config.secretsKey) });
      if (change === "creator") await update({ createdBy: member });
      return catalog;
    });
    await discover();
    expect(list).toHaveBeenCalledTimes(1);
    expect(await tools()).toEqual(before);
  },
);
