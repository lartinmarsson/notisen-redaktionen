import { BotSchema, BotToolsResponseSchema, MessagesResponseSchema, type BotToolsResponse } from "@redaktionen/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectorTools } from "../src/db/schema.js";
import { type CatalogEntry, rankTools } from "../src/gateway/tool-search.js";
import type { ChatMessage, ToolSpec } from "../src/providers/types.js";
import { addConnector, enable, modelName } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { EKONOMI_TOOLS, WORKSPACE_TOOLS } from "./support/tool-catalog.js";

let t: TestHub;
let martin: Client; // admin
let ekonomi: FakeMcpServer;
let workspace: FakeMcpServer;
let ekonomiId: string;
let workspaceId: string;

const suffix = Date.now().toString(36);

/** Every tool of the connector reviewed as the server describes it (what an admin would do one by one). */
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

async function toolsOf(botId: string): Promise<BotToolsResponse> {
  const res = await martin.get(`/bots/${botId}/tools`);
  expect(res.status).toBe(200);
  return BotToolsResponseSchema.parse(res.body);
}

const tokensOf = (specs: ToolSpec[]) => Math.ceil(specs.reduce((n, s) => n + JSON.stringify(s).length, 0) / 4);
const toolResults = (msgs: ChatMessage[]) => msgs.filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool").map((m) => m.content);

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  ekonomi = await startFakeMcp({ extraTools: EKONOMI_TOOLS, noDefaultTools: true });
  workspace = await startFakeMcp({ extraTools: WORKSPACE_TOOLS, noDefaultTools: true });
  ekonomiId = (await addConnector(martin, ekonomi, { mode: "none" }, { name: `Ekonomi ${suffix}` })).id;
  workspaceId = (await addConnector(martin, workspace, { mode: "none" }, { name: `Workspace ${suffix}` })).id;
  await reviewAll(ekonomiId);
  await reviewAll(workspaceId);
});
afterAll(async () => {
  await t.close();
  await ekonomi.stop();
  await workspace.stop();
});
beforeEach(() => t.script.reset());

describe("ranking (BM25, Swedish and English)", () => {
  it("finds Bildnotisen upload from the Swedish request even with English tool descriptions", () => {
    const tools: CatalogEntry[] = [
      { name: "bildhantering__search_images", connector: "Bild Notisen", toolClass: "read",
        params: ["query"], description: "Search the image bank." },
      { name: "bildhantering__upload_image", connector: "Bild Notisen", toolClass: "write",
        params: ["image_base64", "byline"], description: "Upload one article-exclusive image." },
    ];
    for (const q of ["Bildnotisen ladda upp bild arbetsyta public_id", "uppladdning av bild"]) {
      expect(rankTools(tools, q, { limit: 1 })[0]?.entry.name).toBe("bildhantering__upload_image");
    }
  });
  const catalog: CatalogEntry[] = [
    ...EKONOMI_TOOLS.map(
      (x) =>
        ({ name: x.name, description: x.description, connector: "Ekonomi", toolClass: x.readOnly ? "read" : "write", params: x.params }) as const,
    ),
    ...WORKSPACE_TOOLS.map(
      (x) =>
        ({ name: x.name, description: x.description, connector: "Workspace", toolClass: x.readOnly ? "read" : "write", params: x.params }) as const,
    ),
  ];

  it("has 100 fake tools", () => {
    expect(catalog).toHaveLength(100);
    expect(new Set(catalog.map((c) => c.name)).size).toBe(100);
  });

  const cases: [string, string][] = [
    // Swedish queries
    ["skicka fakturan till kunden", "invoice_send"],
    ["skapa ett möte i kalendern", "calendar_create"],
    ["ta bort en kontakt", "contacts_delete"],
    ["svara på mejlet", "mail_reply"],
    ["lägg till en uppgift", "tasks_create"],
    ["hämta utlägg", "expense_get"],
    ["bokför verifikationen", "voucher_book"],
    ["dela dokumentet med en kollega", "docs_share"],
    ["exportera betalningar", "payment_export"],
    ["ny leverantör", "supplier_create"],
    // English queries
    ["send invoice to customer", "invoice_send"],
    ["create calendar event", "calendar_create"],
    ["reply to an email", "mail_reply"],
    ["delete a support ticket", "tickets_delete"],
    ["share a file", "drive_share"],
    ["update spreadsheet values", "sheets_update"],
    ["list customers", "customer_list"],
  ];
  it.each(cases)("%s → %s", (query, expected) => {
    const hits = rankTools(catalog, query, { limit: 8 });
    expect(hits[0]?.entry.name, JSON.stringify(hits.slice(0, 3).map((h) => [h.entry.name, h.score.toFixed(2)]))).toBe(expected);
  });

  it("is deterministic, respects the limit and narrows to a connector", () => {
    const a = rankTools(catalog, "lista", { limit: 8 }).map((h) => h.entry.name);
    const b = rankTools(catalog, "lista", { limit: 8 }).map((h) => h.entry.name);
    expect(a).toEqual(b);
    expect(a.length).toBe(8);
    const only = rankTools(catalog, "list", { limit: 50, connector: "ekonomi" });
    expect(only.length).toBeGreaterThan(5);
    expect(only.every((h) => h.entry.connector === "Ekonomi")).toBe(true);
    // A connector alone lists its tools; words that match nothing return nothing.
    expect(rankTools(catalog, "och", { limit: 5, connector: "Workspace" })).toHaveLength(5);
    expect(rankTools(catalog, "zebrakaffe", { limit: 5 })).toEqual([]);
  });
});

describe("toolLoading: setting, auto threshold and the contract", () => {
  it("auto switches to search above the threshold; all and search are honoured; the effective mode is exposed", async () => {
    const bot = await martin.createBot(t);
    expect(BotSchema.parse(bot).toolLoading).toBe("auto");
    // No connector tools: always all.
    expect((await toolsOf(bot.id)).toolLoading).toMatchObject({ setting: "auto", effective: "all", connectorToolCount: 0, autoThresholdTools: 25 });

    // Read access: the 21 reviewed read tools of Workspace — under the threshold.
    await enable(martin, bot.id, workspaceId, "read");
    let loading = (await toolsOf(bot.id)).toolLoading!;
    expect(loading).toMatchObject({ effective: "all", connectorToolCount: 21 });

    // Read and write: 50 tools — over it.
    await enable(martin, bot.id, workspaceId, "read_write");
    loading = (await toolsOf(bot.id)).toolLoading!;
    expect(loading).toMatchObject({ effective: "search", connectorToolCount: 50 });

    // Exactly at the threshold (25) is still "all"; one more is "search".
    const names = WORKSPACE_TOOLS.map((x) => x.name);
    for (const n of names.slice(0, 25)) {
      expect((await martin.put(`/bots/${bot.id}/tools/${await modelName(martin, workspaceId, n)}`, { rule: "block" })).status).toBe(200);
    }
    expect((await toolsOf(bot.id)).toolLoading).toMatchObject({ effective: "all", connectorToolCount: 25 });
    await martin.put(`/bots/${bot.id}/tools/${await modelName(martin, workspaceId, names[0]!)}`, { rule: "allow" });
    expect((await toolsOf(bot.id)).toolLoading).toMatchObject({ effective: "search", connectorToolCount: 26 });

    // The owner's setting wins over auto.
    let res = await martin.patch(`/bots/${bot.id}`, { toolLoading: "all" });
    expect(res.status).toBe(200);
    expect(res.body.bot.toolLoading).toBe("all");
    expect((await toolsOf(bot.id)).toolLoading).toMatchObject({ setting: "all", effective: "all" });
    res = await martin.patch(`/bots/${bot.id}`, { toolLoading: "search" });
    expect((await toolsOf(bot.id)).toolLoading).toMatchObject({ setting: "search", effective: "search" });
    expect((await martin.patch(`/bots/${bot.id}`, { toolLoading: "sometimes" })).status).toBe(400);

    // The listing marks what search can find; search_tools itself is not a tool with a rule.
    const listing = await toolsOf(bot.id);
    expect(listing.tools.find((x) => x.name === "search_tools")).toBeUndefined();
    expect((await martin.put(`/bots/${bot.id}/tools/search_tools`, { rule: "block" })).status).toBe(404);
    const group = listing.connectors.find((c) => c.connector.id === workspaceId)!;
    expect(group.tools.find((x) => x.name.endsWith("notes_create"))?.searchable).toBe(true);
    expect(group.tools.find((x) => x.name.endsWith(names[1]!))?.searchable).toBe(false); // blocked

    // The specs a run gets: built-ins plus search_tools, no connector tool until found.
    const run = await t.hub.ctx.gateway.toolsForRun(bot.id, bot.ownerId);
    expect(run.search).toBe(true);
    expect(run.specs.map((s) => s.name)).toContain("search_tools");
    expect(run.specs.some((s) => s.description.startsWith(`[Workspace ${suffix}]`))).toBe(false);
    const all = await t.hub.ctx.gateway.toolsForRun(bot.id, bot.ownerId, { foundTools: [] });
    expect(all.specs.length).toBe(run.specs.length);
  });
});

describe("a run in search mode", () => {
  it("measures the prompt: ~100 connector tools all loaded vs loaded on demand", async () => {
    const full = await martin.createBot(t, { toolLoading: "all" });
    const lazy = await martin.createBot(t); // auto
    for (const b of [full, lazy]) {
      await enable(martin, b.id, ekonomiId, "read_write");
      await enable(martin, b.id, workspaceId, "read_write");
    }
    expect((await toolsOf(lazy.id)).toolLoading).toMatchObject({ effective: "search", connectorToolCount: 100 });

    const measure = async (botId: string) => {
      t.script.reset();
      t.script.push({ text: "OK." });
      const { runId } = await martin.send(botId, "Hej");
      expect((await martin.waitForRun(runId!)).status).toBe("completed");
      const specs = t.script.offeredSpecs[0]!;
      const system = t.script.requests[0]![0]!.content as string;
      return { specs, tools: specs.length, toolTokens: tokensOf(specs), systemTokens: Math.ceil(system.length / 4), system };
    };
    const a = await measure(full.id);
    const s = await measure(lazy.id);
    const builtinTokens = tokensOf(a.specs.filter((x) => !x.description.startsWith("[")));
    const searchTool = s.specs.find((x) => x.name === "search_tools")!;
    const report = {
      all: { tools: a.tools, toolTokens: a.toolTokens, systemTokens: a.systemTokens, total: a.toolTokens + a.systemTokens },
      search: { tools: s.tools, toolTokens: s.toolTokens, systemTokens: s.systemTokens, total: s.toolTokens + s.systemTokens },
      builtinToolTokens: builtinTokens,
      connectorToolTokensAll: a.toolTokens - builtinTokens,
      searchToolTokens: tokensOf([searchTool]),
    };
    console.log(`[tool-search measurement] ${JSON.stringify(report)}`);
    expect(a.tools - s.tools).toBe(99); // 100 connector tools out, search_tools in
    expect(s.system).toContain("search_tools");
    expect(a.system).not.toContain("search_tools");
    expect(s.toolTokens + s.systemTokens).toBeLessThan((a.toolTokens + a.systemTokens) * 0.6);
  });

  it("the fake model searches and calls the tool it found in one run; the trace stubs carry it into the next run", async () => {
    const bot = await martin.createBot(t);
    await enable(martin, bot.id, ekonomiId, "read_write");
    await enable(martin, bot.id, workspaceId, "read_write");
    const invoiceList = await modelName(martin, ekonomiId, "invoice_list");
    const before = ekonomi.calls.filter((c) => c.tool === "invoice_list").length;

    t.script.push(
      { toolCalls: [{ name: "search_tools", args: { query: "lista fakturor" } }] },
      (msgs) => {
        const found = toolResults(msgs).at(-1)!;
        expect(found).toContain(invoiceList);
        return { toolCalls: [{ name: invoiceList, args: { due_date: "2026-12-31" } }] };
      },
      { text: "Här är fakturorna." },
    );
    const { runId } = await martin.send(bot.id, "Vilka fakturor har vi?");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(t.script.offered[0]).toContain("search_tools");
    expect(t.script.offered[0]).not.toContain(invoiceList);
    expect(t.script.offered[1]).toContain(invoiceList);
    expect(t.script.offered[2]).toContain(invoiceList);
    // Only the found tools are added, not the whole catalog.
    expect(t.script.offered[1]!.length - t.script.offered[0]!.length).toBeLessThanOrEqual(t.hub.ctx.config.toolSearch.topK);
    expect(ekonomi.calls.filter((c) => c.tool === "invoice_list").length).toBe(before + 1);
    expect(toolResults(t.script.requests[2]!).at(-1)).toContain("ok invoice_list");

    // Next run: the history carries both calls as trace stubs, unchanged; the found tool is not loaded again by itself.
    t.script.reset();
    t.script.push({ text: "Samma som förut." });
    const second = await martin.send(bot.id, "Och nu?");
    expect((await martin.waitForRun(second.runId!)).status).toBe("completed");
    const history = t.script.requests[0]!;
    const traced = history.flatMap((m) => (m.role === "assistant" && m.toolCalls ? m.toolCalls.map((c) => c.name) : []));
    expect(traced).toEqual(expect.arrayContaining(["search_tools", invoiceList]));
    expect(toolResults(history).some((c) => c.includes(`[Hubbens anteckning] ${invoiceList}:`))).toBe(true);
    expect(t.script.offered[0]).not.toContain(invoiceList);
  });

  it("a write tool found by search still asks the owner; allowed once it runs", async () => {
    const bot = await martin.createBot(t);
    await enable(martin, bot.id, ekonomiId, "read_write");
    const send = await modelName(martin, ekonomiId, "invoice_send");
    t.script.push(
      { toolCalls: [{ name: "search_tools", args: { query: "skicka fakturan till kunden" } }] },
      { toolCalls: [{ name: send, args: { customer_number: "17" } }] },
      { text: "Skickad." },
    );
    const { runId } = await martin.send(bot.id, "Skicka fakturan till kund 17");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    expect(ekonomi.calls.some((c) => c.tool === "invoice_send")).toBe(false);
    const cards = (await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals as { id: string; tool: string; reason: string }[];
    expect(cards).toHaveLength(1);
    expect(cards[0]!.tool).toBe(send);
    await martin.post(`/approvals/${cards[0]!.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(ekonomi.calls.filter((c) => c.tool === "invoice_send")).toHaveLength(1);
  });

  it("all mode is unchanged: search_tools is not offered and is refused if called", async () => {
    const bot = await martin.createBot(t, { toolLoading: "all" });
    await enable(martin, bot.id, ekonomiId, "read_write");
    const invoiceList = await modelName(martin, ekonomiId, "invoice_list");
    t.script.push({ toolCalls: [{ name: "search_tools", args: { query: "faktura" } }] }, { text: "OK." });
    const { runId } = await martin.send(bot.id, "Hej");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(t.script.offered[0]).toContain(invoiceList);
    expect(t.script.offered[0]).not.toContain("search_tools");
    expect(toolResults(t.script.requests[1]!).at(-1)).toContain("Verktygssökningen används inte");
  });
});

describe("search finds exactly what all would offer (review state changes nothing)", () => {
  let own: FakeMcpServer;
  let ownId: string;
  beforeAll(async () => {
    own = await startFakeMcp({ extraTools: EKONOMI_TOOLS, noDefaultTools: true });
    ownId = (await addConnector(martin, own, { mode: "none" }, { name: `Ekonomi egen ${suffix}` })).id;
    await reviewAll(ownId);
  });
  afterAll(async () => {
    await own.stop();
  });

  /** Makes one tool of the connector never reviewed (as a new tool from the server). */
  async function unreview(connectorId: string, toolName: string) {
    await t.hub.ctx.db
      .update(connectorTools)
      .set({ reviewed: false, reviewedAt: null, reviewedHash: null, reviewedDescription: null })
      .where(sql`${connectorTools.connectorId} = ${connectorId} and ${connectorTools.name} = ${toolName}`);
  }

  it("a blocked tool is not found, and calling it by name is refused", async () => {
    const bot = await martin.createBot(t, { toolLoading: "search" });
    await enable(martin, bot.id, ownId, "read_write");
    const listTool = await modelName(martin, ownId, "customer_list");
    expect((await martin.put(`/bots/${bot.id}/tools/${listTool}`, { rule: "block" })).status).toBe(200);
    t.script.push(
      { toolCalls: [{ name: "search_tools", args: { query: "lista kunder" } }] },
      { toolCalls: [{ name: listTool, args: {} }] },
      { text: "Det gick inte." },
    );
    const { runId } = await martin.send(bot.id, "Lista kunderna");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    const results = toolResults(t.script.requests[2]!);
    expect(results.at(-2)).not.toContain(listTool);
    expect(results.at(-2)).toContain("customer_"); // other customer tools are found
    expect(results.at(-1)).toContain("Verktyget är inte framsökt");
    expect(own.calls.some((c) => c.tool === "customer_list")).toBe(false);
  });

  it("a never-reviewed tool is found, marked, and still asks the owner", async () => {
    await unreview(ownId, "article_list");
    const bot = await martin.createBot(t, { toolLoading: "search" });
    await enable(martin, bot.id, ownId, "read_write");
    const tool = await modelName(martin, ownId, "article_list");
    t.script.push(
      { toolCalls: [{ name: "search_tools", args: { query: "lista artiklar" } }] },
      { toolCalls: [{ name: tool, args: {} }] },
      { text: "Klart." },
    );
    const { runId } = await martin.send(bot.id, "Vilka artiklar har vi?");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const found = toolResults(t.script.requests[1]!).at(-1)!;
    expect(found).toContain(`${tool} — `);
    expect(found).toContain("reviewed: false; ej granskad av admin – kräver godkännande");
    const cards = (await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals as { id: string; tool: string }[];
    expect(cards.map((c) => c.tool)).toEqual([tool]);
    expect(own.calls.some((c) => c.tool === "article_list")).toBe(false);
    await martin.post(`/approvals/${cards[0]!.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(own.calls.filter((c) => c.tool === "article_list")).toHaveLength(1);
  });

  it("a tool changed since review is found, marked, and behaves exactly as in all mode (a card)", async () => {
    const getTool = await modelName(martin, ownId, "customer_get");
    own.setDescription("customer_get", "Hämtar en kund med alla uppgifter, även kontaktpersoner.");
    const sync = await martin.post(`/admin/connectors/${ownId}/sync`);
    expect(sync.body.changed).toEqual(["customer_get"]);

    const outcome = async (toolLoading: "all" | "search") => {
      const bot = await martin.createBot(t, { toolLoading });
      await enable(martin, bot.id, ownId, "read_write");
      const group = (await toolsOf(bot.id)).connectors.find((c) => c.connector.id === ownId)!;
      expect(group.tools.find((x) => x.name === getTool)).toMatchObject({ reviewed: false, offered: true, searchable: true });
      t.script.reset();
      if (toolLoading === "search") t.script.push({ toolCalls: [{ name: "search_tools", args: { query: "hämta kund" } }] });
      t.script.push({ toolCalls: [{ name: getTool, args: {} }] }, { text: "Klart." });
      const { runId } = await martin.send(bot.id, "Hämta kund 1");
      const run = await martin.waitForRun(runId!, ["waiting_approval", "completed", "failed"]);
      const cards = (await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals as { id: string; tool: string; reason: string }[];
      await martin.post(`/runs/${runId}/stop`, {});
      return { run, cards: cards.map((c) => ({ tool: c.tool, reason: c.reason })), found: toolResults(t.script.requests.at(-1)!).join("\n") };
    };
    const all = await outcome("all");
    const search = await outcome("search");
    expect(all.run.status).toBe("waiting_approval");
    expect(search.run.status).toBe("waiting_approval");
    expect(search.run.toolLoading).toBe("search");
    expect(all.run.toolLoading).toBe("all");
    expect(search.cards).toEqual(all.cards);
    expect(search.found).toContain("reviewed: false; ändrad sedan granskning – kräver godkännande");
    expect(own.calls.some((c) => c.tool === "customer_get")).toBe(false);
  });

  it("ToolCall.search: the hits the model saw, in order, stored on the call and shown in the timeline and realtime", async () => {
    await unreview(ownId, "voucher_list");
    const bot = await martin.createBot(t, { toolLoading: "search" });
    await enable(martin, bot.id, ownId, "read_write");
    const ws = await martin.ws();
    t.script.push(
      { toolCalls: [{ name: "search_tools", args: { query: "lista verifikationer" } }] },
      { toolCalls: [{ name: "search_tools", args: { query: "zzqx finns inte" } }] },
      { text: "Klart." },
    );
    const { runId } = await martin.send(bot.id, "Vilka verktyg finns för verifikationer?");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");

    const seen = toolResults(t.script.requests[1]!).at(-1)!;
    const lines = seen.split("\n").filter((l) => l.startsWith("- "));
    const page = MessagesResponseSchema.parse((await martin.get(`/bots/${bot.id}/messages`)).body);
    const calls = page.toolCalls.filter((c) => c.runId === runId && c.tool === "search_tools");
    expect(calls).toHaveLength(2);
    const [hit, miss] = calls;
    // The same list, in the same order, as the text the model got; a true count.
    expect(hit!.search!.hits.length).toBe(lines.length);
    expect(hit!.search!.hits.length).toBeGreaterThan(0);
    hit!.search!.hits.forEach((h, i) => {
      expect(lines[i]!.startsWith(`- ${h.name} — ${h.connectorName}, `)).toBe(true);
      expect(h.reviewed).toBe(!lines[i]!.includes("reviewed: false"));
    });
    const voucher = await modelName(martin, ownId, "voucher_list");
    expect(hit!.search!.hits.find((h) => h.name === voucher)).toMatchObject({ connectorName: `Ekonomi egen ${suffix}`, reviewed: false });
    expect(miss!.search).toEqual({ hits: [] });

    // Realtime carries the same field; other tools carry null. The events can arrive after the HTTP reads above.
    await ws.waitFor((e) => e.type === "tool_call.finished" && e.toolCall.id === hit!.id);
    await ws.waitFor((e) => e.type === "tool_call.finished" && e.toolCall.id === miss!.id);
    const finished = ws
      .ofType("tool_call.finished")
      .map((e) => e.toolCall)
      .filter((c) => c.runId === runId);
    expect(finished.find((c) => c.id === hit!.id)!.search).toEqual(hit!.search);
    ws.close();

    // A refused search (all mode) stores nothing.
    const allBot = await martin.createBot(t, { toolLoading: "all" });
    t.script.push({ toolCalls: [{ name: "search_tools", args: { query: "faktura" } }] }, { text: "OK." });
    const refused = await martin.send(allBot.id, "Hej");
    expect((await martin.waitForRun(refused.runId!)).status).toBe("completed");
    const refusedPage = MessagesResponseSchema.parse((await martin.get(`/bots/${allBot.id}/messages`)).body);
    expect(refusedPage.toolCalls.find((c) => c.tool === "search_tools")!.search ?? null).toBeNull();
  });

  it("property: the searchable set equals the set all mode offers (with unreviewed, blocked and changed tools)", async () => {
    const extra = await startFakeMcp({ extraTools: WORKSPACE_TOOLS, noDefaultTools: true });
    try {
      const extraId = (await addConnector(martin, extra, { mode: "none" }, { name: `Workspace egen ${suffix}` })).id;
      await reviewAll(extraId);
      // Some never reviewed, some changed since review, some blocked, one disabled.
      for (const n of ["calendar_delete", "mail_send", "notes_get"]) await unreview(extraId, n);
      for (const n of ["drive_share", "tickets_update"]) extra.setDescription(n, "Ändrad text från servern.");
      await martin.post(`/admin/connectors/${extraId}/sync`);

      const bot = await martin.createBot(t, { toolLoading: "all" });
      await enable(martin, bot.id, ownId, "read_write");
      await enable(martin, bot.id, extraId, "read_write");
      for (const n of ["docs_update", "contacts_list"]) {
        await martin.put(`/bots/${bot.id}/tools/${await modelName(martin, extraId, n)}`, { rule: "block" });
      }
      await martin.put(`/bots/${bot.id}/tools/${await modelName(martin, extraId, "sheets_get")}`, { enabled: false });

      const gw = t.hub.ctx.gateway;
      const offeredAll = (await gw.toolsForRun(bot.id, bot.ownerId)).specs.filter((x) => x.description.startsWith("[")).map((x) => x.name);
      const catalog = await gw.catalogFor(bot.id, bot.ownerId, {});
      expect(new Set(catalog.map((c) => c.name))).toEqual(new Set(offeredAll));
      expect(offeredAll.length).toBe(100 - 3); // own (50, earlier blocks were on other bots) + extra (50) – 2 blocked – 1 disabled
      const byName = new Map(catalog.map((c) => [c.name, c.review]));
      expect(byName.get(await modelName(martin, extraId, "mail_send"))).toBe("unreviewed");
      expect(byName.get(await modelName(martin, extraId, "drive_share"))).toBe("changed");

      // The listing's searchable flag follows the same rule.
      const listing = await toolsOf(bot.id);
      const searchable = listing.connectors.flatMap((c) => c.tools.filter((x) => x.searchable).map((x) => x.name));
      expect(new Set(searchable)).toEqual(new Set(offeredAll));

      // Same in search mode, and each one is callable once found (every rule after that as in all).
      await martin.patch(`/bots/${bot.id}`, { toolLoading: "search" });
      const lazy = await gw.toolsForRun(bot.id, bot.ownerId, { foundTools: offeredAll });
      expect(lazy.search).toBe(true);
      expect(new Set(lazy.specs.filter((x) => x.description.startsWith("[")).map((x) => x.name))).toEqual(new Set(offeredAll));
      expect(new Set((await gw.catalogFor(bot.id, bot.ownerId, {})).map((c) => c.name))).toEqual(new Set(offeredAll));
    } finally {
      await extra.stop();
    }
  });
});

describe("demo model in search mode", () => {
  it("använd <verktyg> searches first, then calls the tool", async () => {
    const bot = await martin.createBot(t, { toolLoading: "search", modelId: t.demoModelId });
    await enable(martin, bot.id, ekonomiId, "read_write");
    const before = ekonomi.calls.filter((c) => c.tool === "invoice_list").length;
    const { runId } = await martin.send(bot.id, "använd invoice_list");
    const run = await martin.waitForRun(runId!);
    expect(run.status).toBe("completed");
    expect(run.toolLoading).toBe("search");
    expect(ekonomi.calls.filter((c) => c.tool === "invoice_list").length).toBe(before + 1);
    const msgs = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as { text: string; senderType: string }[];
    expect(msgs.some((m) => m.senderType === "bot" && m.text.includes("svarade"))).toBe(true);
  });
});
