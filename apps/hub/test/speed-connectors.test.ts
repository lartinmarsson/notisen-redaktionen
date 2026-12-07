import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { compactJson, formatToolResult } from "../src/connectors/result.js";
import { connectorConnections, connectorTools, events, runs, toolCalls } from "../src/db/schema.js";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, enable, modelName, review, tools } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { EKONOMI_TOOLS, WORKSPACE_TOOLS } from "./support/tool-catalog.js";

/**
 * Speed, connectors: tools the bot used in the thread start the next run (no search_tools round),
 * warming the bot's MCP sessions while the owner writes, and compact JSON results.
 */

let t: TestHub;
let martin: Client;
let fredrik: Client;
let ekonomi: FakeMcpServer;
let workspace: FakeMcpServer;
let ekonomiId: string;
let workspaceId: string;

const DAY = 24 * 3600 * 1000;
const suffix = Date.now().toString(36);

async function reviewAll(connectorId: string) {
  await t.hub.ctx.db
    .update(connectorTools)
    .set({
      reviewed: true,
      reviewedAt: new Date(),
      reviewedHash: sql`${connectorTools.contentHash}`,
      reviewedDescription: sql`${connectorTools.description}`,
    })
    .where(eq(connectorTools.connectorId, connectorId));
}

const toolResults = (msgs: ChatMessage[]) => msgs.filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool").map((m) => m.content);

async function eventCount(): Promise<number> {
  const [row] = await t.hub.ctx.db.select({ n: sql<number>`count(*)::int` }).from(events);
  return row!.n;
}

async function runRow(runId: string) {
  const [row] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, runId));
  return row!;
}

/** Run 1 in the bot's thread: search, then call `tool` (model name) with success. */
async function searchAndCall(botId: string, query: string, tool: string) {
  t.script.reset();
  t.script.push({ toolCalls: [{ name: "search_tools", args: { query } }] }, { toolCalls: [{ name: tool, args: {} }] }, { text: "Klart." });
  const { runId } = await martin.send(botId, `Gör: ${query}`);
  expect((await martin.waitForRun(runId!)).status).toBe("completed");
  expect(t.script.requests).toHaveLength(3);
  return runId!;
}

beforeAll(async () => {
  t = await startHub({ config: { toolSearchRememberMs: DAY } });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  ekonomi = await startFakeMcp({ extraTools: EKONOMI_TOOLS, noDefaultTools: true });
  workspace = await startFakeMcp({ extraTools: WORKSPACE_TOOLS, noDefaultTools: true });
  ekonomiId = (await addConnector(martin, ekonomi, { mode: "none" }, { name: `Ekonomi fart ${suffix}` })).id;
  workspaceId = (await addConnector(martin, workspace, { mode: "none" }, { name: `Workspace fart ${suffix}` })).id;
  await reviewAll(ekonomiId);
  await reviewAll(workspaceId);
});
afterAll(async () => {
  await t.close();
  await ekonomi.stop();
  await workspace.stop();
});
beforeEach(() => t.script.reset());

describe("remembered connector tools (search mode)", () => {
  it("run 2 in the thread gets the tool run 1 found and used, without a search_tools round", async () => {
    const bot = await martin.createBot(t, { toolLoading: "search" });
    await enable(martin, bot.id, ekonomiId, "read_write");
    const invoiceList = await modelName(martin, ekonomiId, "invoice_list");
    await searchAndCall(bot.id, "lista fakturor", invoiceList);
    const before = ekonomi.calls.filter((c) => c.tool === "invoice_list").length;

    t.script.reset();
    t.script.push({ toolCalls: [{ name: invoiceList, args: {} }] }, { text: "Samma lista." });
    const second = await martin.send(bot.id, "Och fakturorna nu?");
    expect((await martin.waitForRun(second.runId!)).status).toBe("completed");
    // Two model calls instead of three: the tool is offered from the first one, as an ordinary tool.
    expect(t.script.requests).toHaveLength(2);
    expect(t.script.offered[0]).toContain(invoiceList);
    expect(t.script.offeredSpecs[0]!.find((s) => s.name === invoiceList)!.description).toContain(`[Ekonomi fart ${suffix}]`);
    // search_tools stays for anything else; only the used tool is added, not the search's other hits.
    expect(t.script.offered[0]).toContain("search_tools");
    const ekonomiNames = new Set((await tools(martin, ekonomiId)).map((x) => x.modelName));
    expect(t.script.offered[0]!.filter((n) => ekonomiNames.has(n))).toEqual([invoiceList]);
    expect(ekonomi.calls.filter((c) => c.tool === "invoice_list").length).toBe(before + 1);
    expect(toolResults(t.script.requests[1]!).at(-1)).toContain("ok invoice_list");
  });

  it("most recent first; tools only found, or whose call failed, are not remembered", async () => {
    const bot = await martin.createBot(t, { toolLoading: "search" });
    await enable(martin, bot.id, ekonomiId, "read_write");
    const ekonomiNames = new Set((await tools(martin, ekonomiId)).map((x) => x.modelName));

    // Found by a search, never called.
    t.script.push({ toolCalls: [{ name: "search_tools", args: { query: "kunder" } }] }, { text: "Jag hittade verktygen." });
    const first = await martin.send(bot.id, "Vilka kundverktyg finns?");
    expect((await martin.waitForRun(first.runId!)).status).toBe("completed");
    const run = await runRow(first.runId!);
    expect(await t.hub.ctx.gateway.rememberedTools(run, martin.user.id, {})).toEqual([]);

    // Called, but the call did not succeed.
    const customerList = await modelName(martin, ekonomiId, "customer_list");
    const failed = await searchAndCall(bot.id, "lista kunder", customerList);
    await t.hub.ctx.db.update(toolCalls).set({ outcome: "error" }).where(and(eq(toolCalls.runId, failed), eq(toolCalls.tool, customerList)));
    expect(await t.hub.ctx.gateway.rememberedTools(run, martin.user.id, {})).toEqual([]);

    // Two successful ones: the latest first.
    const invoiceList = await modelName(martin, ekonomiId, "invoice_list");
    const articleList = await modelName(martin, ekonomiId, "article_list");
    await searchAndCall(bot.id, "lista fakturor", invoiceList);
    await searchAndCall(bot.id, "lista artiklar", articleList);
    expect(await t.hub.ctx.gateway.rememberedTools(run, martin.user.id, {})).toEqual([articleList, invoiceList]);

    t.script.reset();
    t.script.push({ text: "OK." });
    const next = await martin.send(bot.id, "Hej igen");
    expect((await martin.waitForRun(next.runId!)).status).toBe("completed");
    expect(new Set(t.script.offered[0]!.filter((n) => ekonomiNames.has(n)))).toEqual(new Set([invoiceList, articleList]));
  });

  it("another thread or another bot is not affected; neither are scans", async () => {
    const bot = await martin.createBot(t, { toolLoading: "search" });
    const other = await martin.createBot(t, { toolLoading: "search" });
    for (const b of [bot, other]) await enable(martin, b.id, ekonomiId, "read_write");
    const invoiceList = await modelName(martin, ekonomiId, "invoice_list");
    const runId = await searchAndCall(bot.id, "lista fakturor", invoiceList);
    const run = await runRow(runId);
    const gw = t.hub.ctx.gateway;
    expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([invoiceList]);
    // Another thread of the same bot, the same thread with another bot, a scan or a brief in the thread.
    expect(await gw.rememberedTools({ ...run, threadId: "00000000-0000-4000-8000-000000000000" }, martin.user.id, {})).toEqual([]);
    expect(await gw.rememberedTools({ ...run, botId: other.id }, martin.user.id, {})).toEqual([]);
    expect(await gw.rememberedTools({ ...run, trigger: "scan" }, martin.user.id, {})).toEqual([]);
    expect(await gw.rememberedTools({ ...run, trigger: "brief" }, martin.user.id, {})).toEqual([]);

    // The other bot's own run starts without it.
    t.script.reset();
    t.script.push({ text: "OK." });
    const second = await martin.send(other.id, "Hej");
    expect((await martin.waitForRun(second.runId!)).status).toBe("completed");
    expect(t.script.offered[0]).not.toContain(invoiceList);
  });

  it("only calls within toolSearchRememberMs count; 0 turns it off (today's behaviour)", async () => {
    const bot = await martin.createBot(t, { toolLoading: "search" });
    await enable(martin, bot.id, ekonomiId, "read_write");
    const invoiceList = await modelName(martin, ekonomiId, "invoice_list");
    const runId = await searchAndCall(bot.id, "lista fakturor", invoiceList);
    const run = await runRow(runId);
    const gw = t.hub.ctx.gateway;
    const age = async (ms: number) =>
      t.hub.ctx.db
        .update(toolCalls)
        .set({ createdAt: new Date(Date.now() - ms) })
        .where(eq(toolCalls.runId, runId));
    await age(DAY - 3600_000);
    expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([invoiceList]);
    await age(DAY + 3600_000);
    expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([]);
    await age(0);

    t.hub.ctx.config.toolSearchRememberMs = 0;
    try {
      expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([]);
      t.script.reset();
      t.script.push({ toolCalls: [{ name: "search_tools", args: { query: "lista fakturor" } }] }, { text: "OK." });
      const second = await martin.send(bot.id, "Fakturorna igen?");
      expect((await martin.waitForRun(second.runId!)).status).toBe("completed");
      expect(t.script.offered[0]).not.toContain(invoiceList);
      expect(t.script.offered[1]).toContain(invoiceList); // found by the search, as before
    } finally {
      t.hub.ctx.config.toolSearchRememberMs = DAY;
    }
  });

  it("a tool whose access was removed, whose connector was turned off or that was blocked is neither offered nor callable", async () => {
    const own = await startFakeMcp({ extraTools: EKONOMI_TOOLS, noDefaultTools: true });
    try {
      const ownId = (await addConnector(martin, own, { mode: "none" }, { name: `Ekonomi egen fart ${suffix}` })).id;
      await reviewAll(ownId);
      const bot = await martin.createBot(t, { toolLoading: "search" });
      await enable(martin, bot.id, ownId, "read_write");
      await enable(martin, bot.id, workspaceId, "read_write");
      const invoiceList = await modelName(martin, ownId, "invoice_list");
      const runId = await searchAndCall(bot.id, "lista fakturor", invoiceList);
      const run = await runRow(runId);
      const gw = t.hub.ctx.gateway;
      expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([invoiceList]);

      /** The next run calls the tool by name at once; returns what the model got back. */
      const callDirectly = async () => {
        const calls = own.calls.length;
        t.script.reset();
        t.script.push({ toolCalls: [{ name: invoiceList, args: {} }] }, { text: "Det gick inte." });
        const { runId: r } = await martin.send(bot.id, "Fakturorna?");
        expect((await martin.waitForRun(r!)).status).toBe("completed");
        expect(t.script.offered[0]).not.toContain(invoiceList);
        expect(own.calls.length).toBe(calls);
        return toolResults(t.script.requests[1]!).at(-1)!;
      };

      // The owner removes the bot's access.
      expect((await martin.put(`/bots/${bot.id}/connectors/${ownId}`, { access: "off" })).status).toBe(200);
      expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([]);
      expect(await callDirectly()).toContain("Fel:");
      await martin.put(`/bots/${bot.id}/connectors/${ownId}`, { access: "read_write" });
      expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([invoiceList]);

      // The admin turns the connector off.
      expect((await martin.patch(`/admin/connectors/${ownId}`, { enabled: false })).status).toBe(200);
      expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([]);
      expect(await callDirectly()).toContain("avstängd");
      expect((await martin.patch(`/admin/connectors/${ownId}`, { enabled: true })).status).toBe(200);
      expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([invoiceList]);

      // The owner blocks the tool.
      expect((await martin.put(`/bots/${bot.id}/tools/${invoiceList}`, { rule: "block" })).status).toBe(200);
      expect(await gw.rememberedTools(run, martin.user.id, {})).toEqual([]);
      expect(await callDirectly()).toContain("Fel:");
    } finally {
      await own.stop();
    }
  });
});

describe("warming a bot's connectors (POST /bots/:id/warm)", () => {
  const svc = () => t.hub.ctx.connectors;
  const unthrottle = () => (svc() as unknown as { warmedAt: Map<string, number> }).warmedAt.clear();
  async function until(pred: () => boolean, ms = 4000) {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  it("owner only; opens the sessions of connectors with access, in the background; no tool call, no log entry", async () => {
    const bot = await martin.createBot(t, { toolLoading: "all" });
    await enable(martin, bot.id, ekonomiId, "read");
    await enable(martin, bot.id, workspaceId, "off");
    await svc().pool.close({ userId: martin.user.id });
    expect(svc().pool.has(ekonomiId, martin.user.id)).toBe(false);
    const calls = ekonomi.calls.length;
    const eventsBefore = await eventCount();

    expect((await fredrik.post(`/bots/${bot.id}/warm`)).status).toBe(403);
    expect(svc().pool.has(ekonomiId, martin.user.id)).toBe(false);

    const res = await martin.post(`/bots/${bot.id}/warm`);
    expect(res.status).toBe(204);
    await until(() => svc().pool.has(ekonomiId, martin.user.id));
    expect(svc().pool.has(workspaceId, martin.user.id)).toBe(false); // access off
    expect(ekonomi.calls.length).toBe(calls);
    const eventsAfter = await eventCount();
    expect(eventsAfter).toBe(eventsBefore);

    // The run's call uses the warmed session.
    const listTool = await modelName(martin, ekonomiId, "invoice_list");
    t.script.push({ toolCalls: [{ name: listTool, args: {} }] }, { text: "Klart." });
    const { runId } = await martin.send(bot.id, "Fakturor?");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(ekonomi.calls.length).toBe(calls + 1);
  });

  it("throttled: once a minute per bot, and a few bots at a time", async () => {
    const bot = await martin.createBot(t);
    await enable(martin, bot.id, ekonomiId, "read");
    unthrottle();
    await svc().pool.close({ userId: martin.user.id });
    expect(await svc().warmBot(bot)).toBe(1);
    await svc().pool.close({ userId: martin.user.id });
    expect(await svc().warmBot(bot)).toBeNull();
    expect((await martin.post(`/bots/${bot.id}/warm`)).status).toBe(204);
    await new Promise((r) => setTimeout(r, 300));
    expect(svc().pool.has(ekonomiId, martin.user.id)).toBe(false);

    // Another bot is not held back by the first one's minute, but by the cap on warm-ups at a time.
    const other = await martin.createBot(t);
    await enable(martin, other.id, ekonomiId, "read");
    const internals = svc() as unknown as { warmRunning: number };
    internals.warmRunning = 4;
    try {
      expect(await svc().warmBot(other)).toBeNull();
    } finally {
      internals.warmRunning = 0;
    }
    expect(await svc().warmBot(other)).toBe(1);
  });

  it("a broken connector fells nothing: a rejected key keeps its status, an unreachable server is skipped", async () => {
    const keyed = await startFakeMcp({ auth: "keys", keys: { "nyckel-1": "martin@konto" } });
    const dead = await startFakeMcp();
    try {
      const keyedRow = await addConnector(martin, keyed, { mode: "user_secret" }, { name: `Nyckel fart ${suffix}` });
      const deadRow = await addConnector(martin, dead, { mode: "none" }, { name: `Död fart ${suffix}` });
      const bot = await martin.createBot(t, { toolLoading: "all" });
      await enable(martin, bot.id, keyedRow.id, "read", "nyckel-1");
      await enable(martin, bot.id, deadRow.id, "read");
      await enable(martin, bot.id, ekonomiId, "read");
      await svc().pool.close({ userId: martin.user.id });
      await dead.stop();
      delete keyed.opts.keys["nyckel-1"]; // the key is no longer accepted
      const eventsBefore = await eventCount();

      unthrottle();
      expect(await svc().warmBot(bot)).toBe(1); // only Ekonomi
      expect(svc().pool.has(ekonomiId, martin.user.id)).toBe(true);
      expect(svc().pool.has(keyedRow.id, martin.user.id)).toBe(false);
      expect(svc().pool.has(deadRow.id, martin.user.id)).toBe(false);
      const [conn] = await t.hub.ctx.db
        .select({ status: connectorConnections.status })
        .from(connectorConnections)
        .where(and(eq(connectorConnections.connectorId, keyedRow.id), eq(connectorConnections.userId, martin.user.id)));
      expect(conn!.status).toBe("connected");
      const eventsAfter = await eventCount();
      expect(eventsAfter).toBe(eventsBefore);

      // A real call still records it as before.
      await review(martin, keyedRow.id, "list_notes", { toolClass: "read", categories: [] });
      t.script.push({ toolCalls: [{ name: `${keyedRow.slug}__list_notes`, args: {} }] }, { text: "Okej." });
      const { runId } = await martin.send(bot.id, "Anteckningar?");
      expect((await martin.waitForRun(runId!)).status).toBe("completed");
      expect((await martin.get(`/connectors/${keyedRow.id}`)).body.connector.status).toBe("needs_auth");
    } finally {
      await keyed.stop();
    }
  });

  it("a warmed session follows the idle rule like any other", async () => {
    const bot = await martin.createBot(t);
    await enable(martin, bot.id, ekonomiId, "read");
    await svc().pool.close({ userId: martin.user.id });
    unthrottle();
    expect(await svc().warmBot(bot)).toBe(1);
    expect(svc().pool.has(ekonomiId, martin.user.id)).toBe(true);
    const cfg = t.hub.ctx.config.connectors;
    const idle = cfg.sessionIdleMs;
    cfg.sessionIdleMs = 1;
    try {
      await new Promise((r) => setTimeout(r, 20));
      (svc().pool as unknown as { sweep(): void }).sweep();
      await until(() => !svc().pool.has(ekonomiId, martin.user.id));
    } finally {
      cfg.sessionIdleMs = idle;
    }
  });

  describe("OAuth", () => {
    let oauth: FakeMcpServer;
    beforeAll(async () => {
      oauth = await startFakeMcp({ auth: "oauth", dcr: true });
    });
    afterAll(async () => {
      await oauth.stop();
    });

    async function signIn(connectorId: string, account: string) {
      const res = await martin.post(`/connectors/${connectorId}/connect`);
      expect(res.status).toBe(200);
      const provider = await fetch(new URL(res.body.authorizationUrl), { redirect: "manual", headers: { "x-fake-user": account } });
      const back = await fetch(provider.headers.get("location")!, { redirect: "manual", headers: { cookie: martin.cookie } });
      expect(new URL(back.headers.get("location")!).searchParams.get("connection")).toBe("connected");
    }
    const expire = (connectorId: string) =>
      t.hub.ctx.db
        .update(connectorConnections)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(connectorConnections.connectorId, connectorId));

    it("refreshes an expiring token while warming; a refused refresh leaves the status alone", async () => {
      const row = await addConnector(martin, oauth, { mode: "oauth" }, { name: `OAuth fart ${suffix}` });
      await signIn(row.id, "martin@fart");
      const bot = await martin.createBot(t);
      await martin.put(`/bots/${bot.id}/connectors/${row.id}`, { access: "read" });

      await expire(row.id);
      await svc().pool.close({ userId: martin.user.id });
      const refreshes = () => oauth.tokenRequests.filter((r) => r.grant === "refresh_token").length;
      const before = refreshes();
      unthrottle();
      expect(await svc().warmBot(bot)).toBe(1);
      expect(refreshes()).toBe(before + 1);
      expect(svc().pool.has(row.id, martin.user.id)).toBe(true);

      oauth.revokeAccount("martin@fart");
      await expire(row.id);
      await svc().pool.close({ userId: martin.user.id });
      const eventsBefore = await eventCount();
      const beforeRefused = refreshes();
      unthrottle();
      expect(await svc().warmBot(bot)).toBe(0);
      // At least the warm-up's own try (the session just closed may also have tried once on its way out).
      expect(refreshes()).toBeGreaterThan(beforeRefused);
      expect((await martin.get(`/connectors/${row.id}`)).body.connector.status).toBe("connected");
      const eventsAfter = await eventCount();
      expect(eventsAfter).toBe(eventsBefore);
    });
  });
});

describe("compact JSON results", () => {
  const pretty = JSON.stringify(
    { rows: [{ id: 1, name: "Anna  Svensson", note: "rad ett\nrad två", tal: 12345678901234567890 }], next: null, tom: [], "nyckel med mellanslag": "a \" b" },
    null,
    2,
  ).replace("12345678901234567000", "12345678901234567890");

  it("valid JSON is written compactly and means exactly the same", () => {
    const out = compactJson(pretty);
    expect(out.length).toBeLessThan(pretty.length);
    expect(out).not.toContain("\n");
    expect(out.startsWith('{"rows":[{"id":1,')).toBe(true);
    expect(JSON.parse(out)).toEqual(JSON.parse(pretty));
    // Strings, escapes and number literals are kept as the server wrote them (no float rounding).
    expect(out).toContain('"Anna  Svensson"');
    expect(out).toContain('"rad ett\\nrad två"');
    expect(out).toContain('"a \\" b"');
    expect(out).toContain("12345678901234567890");
    expect(compactJson("  [ 1, 2,\n 3 ]  ")).toBe("[1,2,3]");
  });

  it("text that is not JSON (or not an object or array) is left as it is", () => {
    for (const text of ["Hej, här är  svaret.\n\nRad två.", "{ inte json", "[1, 2", '  "bara en sträng"  ', "42", ""]) {
      expect(compactJson(text)).toBe(text);
    }
  });

  it("formatToolResult compacts before the cap; structured content is compact; the cap note says how to get the rest", () => {
    const res = formatToolResult({ content: [{ type: "text", text: pretty }, { type: "text", text: "Klart  ." }] }, 20_000);
    expect(res.text).toBe(`${compactJson(pretty)}\n\nKlart  .`);
    expect(formatToolResult({ structuredContent: { a: [1, 2], b: "x y" } }, 1000).text).toBe('{"a":[1,2],"b":"x y"}');

    // Pretty JSON over the cap that fits once compact is not cut.
    const big = JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ id: i, title: `Post ${i}` })) }, null, 4);
    const max = compactJson(big).length + 10;
    expect(big.length).toBeGreaterThan(max);
    expect(formatToolResult({ content: [{ type: "text", text: big }] }, max).text).toBe(compactJson(big));

    const cut = formatToolResult({ content: [{ type: "text", text: "x".repeat(500) }] }, 100).text;
    expect(cut.startsWith("x".repeat(100))).toBe(true);
    expect(cut).toContain("[Avkortat: 400 tecken till visas inte");
    expect(cut).toContain("ofullständigt");
    expect(cut).toContain("mindre i taget");
  });
});
