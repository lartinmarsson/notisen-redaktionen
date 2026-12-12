import { AcceptConnectorToolsResponseSchema, ApprovalSchema, BotConnectorSchema, BotToolsResponseSchema } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, enable, review, toolCall, tools } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * "Godta appens märkning" (admin, one step for every unreviewed tool) and the owner's three choices
 * per bot and app: Bara läsa, Läsa och skriva – fråga först, Läsa och skriva utan att fråga.
 */

let t: TestHub;
let martin: Client; // admin
let fredrik: Client;
let fake: FakeMcpServer;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  // spara_bolag: a write the server says stays inside the app (openWorldHint false), like the CRM's.
  fake = await startFakeMcp({
    extraTools: [{ name: "spara_bolag", description: "Sparar ett bolag i CRM.", params: ["namn"], readOnly: false, openWorld: false }],
  });
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});
beforeEach(() => t.script.reset());

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;

async function pending(c: Client, botId: string) {
  return ((await c.get(`/approvals?status=pending&botId=${botId}`)).body.approvals as unknown[]).map((a) => ApprovalSchema.parse(a));
}

async function setup(access: "read" | "read_write" = "read_write") {
  const connector = await addConnector(martin, fake);
  const bot = await martin.createBot(t);
  await enable(martin, bot.id, connector.id, access);
  return { connector, bot, tool: (name: string) => `${connector.slug}__${name}` };
}

async function accept(c: Client, connectorId: string) {
  return c.post(`/admin/connectors/${connectorId}/tools/accept`, {});
}

async function setWriteRule(c: Client, botId: string, connectorId: string, access: string, writeRule?: string) {
  return c.put(`/bots/${botId}/connectors/${connectorId}`, writeRule === undefined ? { access } : { access, writeRule });
}

async function group(c: Client, botId: string, connectorId: string) {
  const body = BotToolsResponseSchema.parse((await c.get(`/bots/${botId}/tools`)).body);
  return body.connectors.find((g) => g.connector.id === connectorId)!;
}

/** Runs one tool call and says whether it ran straight through (true) or parked on a card (false). */
async function runs(botId: string, name: string, args: Record<string, unknown> = {}): Promise<boolean> {
  t.script.push(toolCall(name, args), { text: "Klart." });
  const { runId } = await martin.send(botId, `Kör ${name}`);
  const run = await martin.waitForRun(runId!, ["completed", "failed", "stopped", "waiting_approval"]);
  return run.status === "completed";
}

describe("Godta appens märkning", () => {
  it("reviews every unreviewed tool as the server labels it: reads run without a card, writes still ask", async () => {
    const { connector, bot, tool } = await setup();
    expect((await accept(fredrik, connector.id)).status).toBe(403);

    const res = await accept(martin, connector.id);
    expect(res.status).toBe(200);
    const out = AcceptConnectorToolsResponseSchema.parse(res.body);
    // send_message, create_draft, delete_item and spara_bolag write; everything else reads.
    expect(out).toMatchObject({ reviewed: connector.toolCount, writes: 4, forbidden: 0 });
    expect(out.reads + out.writes).toBe(out.reviewed);
    expect(out.tools.every((x) => x.reviewed && x.reviewedBy !== null && x.reviewedAt !== null)).toBe(true);
    const byName = Object.fromEntries(out.tools.map((x) => [x.name, x]));
    expect(byName.list_notes).toMatchObject({ effectiveClass: "read", effectiveCategories: [] });
    expect(byName.send_message).toMatchObject({ effectiveClass: "write", effectiveCategories: ["send_external"] });
    expect(byName.delete_item).toMatchObject({ effectiveClass: "write", effectiveCategories: ["send_external", "delete"] });
    expect((await martin.get(`/admin/connectors/${connector.id}`)).body.connector.unreviewedCount).toBe(0);

    // One activity entry with the count.
    const events = (await martin.get("/admin/events?types=connector.tools_reviewed&limit=200")).body.events as {
      objectId: string;
      payload: Record<string, unknown>;
    }[];
    const mine = events.filter((e) => e.objectId === connector.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.payload).toMatchObject({ count: out.reviewed, reads: out.reads, writes: 4 });

    expect(await runs(bot.id, tool("list_notes"))).toBe(true);
    expect(fake.calls.some((c) => c.tool === "list_notes")).toBe(true);
    expect(await runs(bot.id, tool("send_message"), { to: "Anna", text: "Hej" })).toBe(false);

    // Nothing left: a second time reviews nothing and logs nothing.
    expect(AcceptConnectorToolsResponseSchema.parse((await accept(martin, connector.id)).body).reviewed).toBe(0);
  });

  it("keeps a never-allowed mapping an admin made before (G-06)", async () => {
    const { connector, bot, tool } = await setup();
    const funds = (await tools(martin, connector.id)).find((x) => x.name === "transfer_funds")!;
    const mapped = await martin.patch(`/admin/connectors/${connector.id}/tools/${funds.id}`, { categories: ["move_money"], reviewed: false });
    expect(mapped.status).toBe(200);

    const out = AcceptConnectorToolsResponseSchema.parse((await accept(martin, connector.id)).body);
    expect(out.forbidden).toBe(1);
    expect(out.tools.find((x) => x.name === "transfer_funds")).toMatchObject({ reviewed: true, forbidden: true });
    await setWriteRule(martin, bot.id, connector.id, "read_write", "allow");
    const before = fake.calls.filter((c) => c.tool === "transfer_funds").length;
    t.script.push(toolCall(tool("transfer_funds"), { amount: 100 }), { text: "Ok." });
    await martin.waitForRun((await martin.send(bot.id, "Flytta pengar")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("spärrad");
    expect(fake.calls.filter((c) => c.tool === "transfer_funds").length).toBe(before);
  });
});

describe("Läsa och skriva utan att fråga", () => {
  it("lets reviewed writes run without a card; delete still asks; a per-tool rule wins", async () => {
    const { connector, bot, tool } = await setup();
    await accept(martin, connector.id);

    const set = await setWriteRule(martin, bot.id, connector.id, "read_write", "allow");
    expect(set.status).toBe(200);
    expect(BotConnectorSchema.parse(set.body.connector)).toMatchObject({ access: "read_write", writeRule: "allow" });
    const g = await group(martin, bot.id, connector.id);
    expect(g.writeRule).toBe("allow");
    expect(g.tools.find((x) => x.name === tool("send_message"))).toMatchObject({ rule: "allow", isDefaultRule: true });
    expect(g.tools.find((x) => x.name === tool("delete_item"))).toMatchObject({ rule: "ask", isDefaultRule: true });

    expect(await runs(bot.id, tool("send_message"), { to: "Bo", text: "Utan kort" })).toBe(true);
    expect(fake.calls.filter((c) => c.tool === "send_message").at(-1)!.args).toEqual({ to: "Bo", text: "Utan kort" });
    expect(await pending(martin, bot.id)).toHaveLength(0);

    // Radera frågar ändå.
    expect(await runs(bot.id, tool("delete_item"), { id: "42" })).toBe(false);
    const [card] = await pending(martin, bot.id);
    expect(card!.categories).toEqual(["send_external", "delete"]);
    await martin.post(`/approvals/${card!.id}/decision`, { decision: "deny" });

    // "Spärra" stored for the tool wins over the app's setting.
    expect((await martin.put(`/bots/${bot.id}/tools/${tool("send_message")}`, { rule: "block" })).status).toBe(200);
    const sent = fake.calls.filter((c) => c.tool === "send_message").length;
    t.script.push(toolCall(tool("send_message"), { to: "C", text: "Nej" }), { text: "Ok." });
    await martin.waitForRun((await martin.send(bot.id, "Skicka igen")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("spärrat");
    expect(fake.calls.filter((c) => c.tool === "send_message").length).toBe(sent);
    // "Fråga varje gång" stored for the tool wins too.
    expect((await martin.put(`/bots/${bot.id}/tools/${tool("send_message")}`, { rule: "ask" })).status).toBe(200);
    expect(await runs(bot.id, tool("send_message"), { to: "D", text: "Fråga" })).toBe(false);
  });

  it("an unreviewed tool still asks, also with the setting on", async () => {
    const { connector, bot, tool } = await setup();
    await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
    await setWriteRule(martin, bot.id, connector.id, "read_write", "allow");
    expect((await group(martin, bot.id, connector.id)).tools.find((x) => x.name === tool("send_message"))).toMatchObject({ rule: "ask" });
    expect(await runs(bot.id, tool("send_message"), { to: "E", text: "Okänd" })).toBe(false);
    const [card] = await pending(martin, bot.id);
    expect(card!.summary).toContain("inte granskat");
  });

  it("only the owner sets it; leaving writeRule out or changing access gives fråga först", async () => {
    const { connector, bot, tool } = await setup();
    await accept(martin, connector.id);
    // Fredrik (even as another user of the same app) cannot touch Martin's bot.
    expect((await setWriteRule(fredrik, bot.id, connector.id, "read_write", "allow")).status).toBe(403);
    expect((await setWriteRule(martin, bot.id, connector.id, "read_write", "sometimes")).status).toBe(400);
    expect((await group(martin, bot.id, connector.id)).writeRule).toBe("ask");

    await setWriteRule(martin, bot.id, connector.id, "read_write", "allow");
    // A PUT without writeRule is an explicit choice of access with fråga först.
    expect(BotConnectorSchema.parse((await setWriteRule(martin, bot.id, connector.id, "read_write")).body.connector).writeRule).toBe("ask");
    expect(await runs(bot.id, tool("send_message"), { to: "F", text: "Frågar" })).toBe(false);

    // Read and back: never "allow" again without choosing it.
    await setWriteRule(martin, bot.id, connector.id, "read_write", "allow");
    expect(BotConnectorSchema.parse((await setWriteRule(martin, bot.id, connector.id, "read", "allow")).body.connector).writeRule).toBe("ask");
    expect((await group(martin, bot.id, connector.id)).writeRule).toBe("ask");
  });

  it("Bara läsa hides the writes, whatever the write setting", async () => {
    const { connector, bot, tool } = await setup();
    await accept(martin, connector.id);
    await setWriteRule(martin, bot.id, connector.id, "read", "allow");
    const g = await group(martin, bot.id, connector.id);
    expect(g).toMatchObject({ access: "read", writeRule: "ask" });
    expect(g.tools.find((x) => x.name === tool("send_message"))!.offered).toBe(false);
    expect(g.tools.find((x) => x.name === tool("list_notes"))!.offered).toBe(true);
    const sent = fake.calls.filter((c) => c.tool === "send_message").length;
    t.script.push(toolCall(tool("send_message"), { to: "G", text: "Nej" }), { text: "Ok." });
    await martin.waitForRun((await martin.send(bot.id, "Skicka")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("får bara läsa");
    expect(fake.calls.filter((c) => c.tool === "send_message").length).toBe(sent);
  });
});

describe("the card's wording for an app's own changes", () => {
  it('a reviewed write the server keeps inside the app says "Ändrar i <app>"; the category stays', async () => {
    const { connector, bot, tool } = await setup();
    await accept(martin, connector.id);
    expect(await runs(bot.id, tool("spara_bolag"), { namn: "Acme" })).toBe(false);
    const [inside] = await pending(martin, bot.id);
    expect(inside).toMatchObject({ categories: ["send_external"], connectorInternal: true, connectorName: connector.name });
    await martin.post(`/approvals/${inside!.id}/decision`, { decision: "deny" });

    // send_message says nothing about staying inside: the usual wording.
    expect(await runs(bot.id, tool("send_message"), { to: "H", text: "Ut" })).toBe(false);
    const [outside] = await pending(martin, bot.id);
    expect(outside).toMatchObject({ categories: ["send_external"], connectorInternal: false });
  });
});
