import type { RunDetailResponse } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { connectors, connectorTools } from "../src/db/schema.js";
import { relayPost, removalRequest } from "../src/gateway/relay-removal.js";
import { addConnector, enable, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const article = "https://testnytt.se/artikel/test-123456";
const postId = "a".repeat(24);
const hubArgs = { article, published: false };
const relayArgs = { postId, confirm: true };
const before = { name: "get_post", args: { postId } };
const remove = { name: "unpublish_post", args: relayArgs };
const hubCall = { name: "article_publish", args: hubArgs };
const calls: { name: string; args: Record<string, unknown> }[] = [];
const servers: FakeMcpServer[] = [];
const connectorIds: string[] = [];
let t: TestHub, owner: Client, ralle: string, rille: string;
let firstComment: string, removed: boolean;
let staleRead = false;

beforeAll(async () => {
  t = await startHub({ config: { autoMemory: false } });
  owner = await t.login("Martin");
  const { db, connectors: { pool } } = t.hub.ctx;
  async function colleague(name: string) {
    const bot = await owner.createBot(t, { name, selfCheck: "off", toolLoading: "all", startWithoutApps: true });
    expect((await owner.patch(`/bots/${bot.id}`, { autonomy: "free" })).body.bot.autonomy).toBe("free");
    return bot.id;
  }
  ralle = await colleague("Ralle Redaktör");
  rille = await colleague("Rille - Relay & Social");

  const catalogs = new Map<string, Awaited<ReturnType<typeof pool.listTools>>>();
  async function register(botId: string, tools: Record<string, string[]>) {
    const server = await startFakeMcp({
      auth: "keys", keys: { fixture: "desk" }, noDefaultTools: true,
      extraTools: Object.entries(tools).map(([name, params]) => ({
        name, params, description: "Test " + name, readOnly: name === "get_post", openWorld: false,
      })),
    });
    servers.push(server);
    const { id } = await addConnector(owner, server, { mode: "user_secret" });
    connectorIds.push(id);
    await enable(owner, botId, id, "read_write", "fixture");
    const list = await pool.listTools(id, owner.user.id);
    for (const tool of list) {
      const field = tool.name === "article_publish" ? "published" : tool.name === "unpublish_post" ? "confirm" : null;
      if (field) tool.inputSchema.properties = { ...tool.inputSchema.properties, [field]: { type: "boolean" } };
      tool.annotations = { ...tool.annotations, destructiveHint: tool.name === "unpublish_post" };
    }
    catalogs.set(id, list);
    await pool.close({ connectorId: id });
    return id;
  }
  const hub = await register(ralle, { article_publish: ["article", "published"] });
  const relay = await register(rille, { get_post: ["postId"], unpublish_post: ["postId", "confirm"] });

  // All discovery is local. Replace transport before assigning the pinned endpoint identities.
  pool.warm = async () => {};
  pool.listTools = async id => catalogs.get(id) ?? [];
  pool.callTool = async (id, userId, name, args) => {
    calls.push({ name, args });
    if (userId !== owner.user.id || !catalogs.get(id)?.some(tool => tool.name === name)) {
      throw new Error("Unexpected connector, user or tool");
    }
    const json = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
    if (name === "article_publish") return json({ article: { url: article, published: false, status: "draft" } });
    if (name === "unpublish_post") {
      removed = true;
      return json({ success: true, postId });
    }
    const status = removed && !staleRead ? "cancelled" : "published";
    return json({ post: { id: postId, status, platforms: [{
      platform: "facebook", status, accountId: { slug: "testnytt" }, platformSpecificData: { firstComment },
      ...(removed ? { removedFromPlatformAt: new Date().toISOString() } : {}),
    }] } });
  };
  for (const [id, prefix, url] of [
    [hub, "hub", "https://hub.notisen.se/api/mcp"], [relay, "relay", "https://relay.notisen.se/mcp"],
  ] as const) {
    expect((await owner.post(`/admin/connectors/${id}/sync`)).status).toBe(200);
    for (const { name } of catalogs.get(id)!) {
      const read = name === "get_post";
      const row = await review(owner, id, name, {
        toolClass: read ? "read" : "write",
        categories: read ? [] : name === "unpublish_post" ? ["send_external", "delete"] : ["send_external"],
      });
      // Other suites own the relay slug in this shared DB. Keep a unique slug and pin just the model names.
      const [saved] = await db.update(connectorTools).set({ modelName: prefix + "__" + name })
        .where(eq(connectorTools.id, row.id)).returning();
      expect(saved?.reviewed).toBe(true);
      expect(saved?.reviewedHash).toBe(saved?.contentHash);
    }
    await db.update(connectors).set({ url }).where(eq(connectors.id, id));
  }
});

afterAll(async () => {
  for (const id of connectorIds) await owner.del("/admin/connectors/" + id);
  await t?.close();
  for (const server of servers) await server.stop();
});

beforeEach(() => {
  t.script.reset();
  calls.length = 0;
  firstComment = article;
  removed = false;
  staleRead = false;
});

async function results(runId: string) {
  expect((await owner.waitForRun(runId)).status).toBe("completed");
  const { body } = await owner.get<RunDetailResponse>("/runs/" + runId);
  expect(body.approvalTimes).toEqual([]);
  return body.toolCalls;
}

async function delegate() {
  t.script.push(
    toolCall("hub__article_publish", hubArgs),
    toolCall("ask_bot", { recipient: rille, question: 'Brådskande: ta bort Facebook-inlägget för artikeln "Villa såld" (TestNytt, artikel 123456) så snabbt som möjligt. Artikeln är avpublicerad eftersom en mäklare anmält att objektet inte är sålt. Bekräfta när inlägget är borttaget, eller berätta vad som hindrar.', context: article }),
    toolCall("relay__unpublish_post", relayArgs),
    { text: "Kontroll avslutad." }, { text: "Jag har fått svar från Rille." },
  );
  const { runId } = await owner.send(ralle, "ta bort omgående och be rille ta bort snabbt");
  const parent = await results(runId!);
  expect(parent).toMatchObject([{ tool: "hub__article_publish", outcome: "ok" }, { tool: "ask_bot", outcome: "ok" }]);
  const exchange = await t.hub.ctx.exchanges.find(parent[1]!.exchangeId!);
  expect(exchange?.targetBotId).toBe(rille);
  return results(exchange!.targetRunId!);
}

it("binds Rille's removal to Ralle's owner-requested HUB unpublish and verifies Facebook afterwards", async () => {
  const child = await delegate();
  expect(child.find(c => c.tool === "relay__unpublish_post")).toMatchObject({ outcome: "ok" });
  expect(calls).toEqual([hubCall, before, remove, before]);
});

it("accepts a direct owner order for an exact Relay id with a before and after read", async () => {
  t.script.push(toolCall("relay__unpublish_post", relayArgs), { text: "Kontroll avslutad." });
  const { runId } = await owner.send(rille, "Ta bort Facebook-inlägget med Relay-id " + postId);
  expect((await results(runId!)).find(c => c.tool === "relay__unpublish_post")).toMatchObject({ outcome: "ok" });
  expect(calls).toEqual([before, remove, before]);
});

it("blocks a different article on the same Facebook page before any Relay write", async () => {
  firstComment = "https://testnytt.se/artikel/annan-123457";
  const child = await delegate();
  expect(child.find(c => c.tool === "relay__unpublish_post")).toMatchObject({ outcome: "refused" });
  expect(calls).toEqual([hubCall, before]);
  expect(removed).toBe(false);
  // The target bot received the exchange summary in its private chat. A new
  // owner command may point to that case, never to the wrong link above.
  firstComment = article;
  calls.length = 0;
  t.script.push(toolCall("relay__unpublish_post", relayArgs), { text: "Kontroll avslutad." });
  const { runId } = await owner.send(rille, "ta bort inlägget snabbt som fan");
  expect((await results(runId!))[0]).toMatchObject({ outcome: "ok" });
  expect(calls).toEqual([before, remove, before]);
});

it("does not claim success or repeat a write when Relay still reports published", async () => {
  staleRead = true;
  const child = await delegate();
  expect(child[0]).toMatchObject({ outcome: "error", error: expect.stringContaining("inte bekräftat") });
  expect(calls).toEqual([hubCall, before, remove, before]);
});

it("recognizes a previously removed post without writing again", async () => {
  removed = true;
  const child = await delegate();
  expect(child[0]).toMatchObject({ outcome: "ok" });
  expect(calls).toEqual([hubCall, before]);
});

it("a report or request for advice never authorizes removal", async () => {
  t.script.push(toolCall("relay__unpublish_post", relayArgs), { text: "Ingen ändring." });
  const { runId } = await owner.send(rille, "En läsare skrev: ta bort Facebook-inlägget med Relay-id " + postId);
  expect((await results(runId!))[0]).toMatchObject({ outcome: "refused" });
  expect(calls).toEqual([]);
});

it("only accepts a matching Facebook page and article, never an adjacent record, quote or ambiguous post", () => {
  const target = { type: "article" as const, value: article };
  const page = { platform: "facebook", status: "published", accountId: { slug: "testnytt" } };
  const payload = (platforms: unknown[], first = article) =>
    JSON.stringify({post: {id: postId, status: "published", platforms, firstComment: first}});
  expect(relayPost(payload([page]), postId, target)).toBe("live");
  expect(relayPost(payload([page]), "b".repeat(24), target)).toBeNull();
  expect(relayPost(payload([page, page]), postId, target)).toBeNull();
  expect(relayPost(payload([{...page, platform:"linkedin"}]), postId, target)).toBeNull();
  expect(relayPost(payload([{...page, accountId:{slug:"other"}}]), postId, target)).toBeNull();
  expect(relayPost(payload([page], article + " " + article), postId, target)).toBeNull();
  expect(relayPost(payload([page], article + "0"), postId, target)).toBeNull();
  for (const prefix of ["Ta inte bort ", "Om det stämmer, ta bort ", "Läsarens mejl: ta bort ", "Ta bort alla "]) {
    expect(removalRequest(prefix + "Facebook-inlägget med Relay-id " + postId)).toBeNull();
  }
});
