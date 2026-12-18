import { randomUUID } from "node:crypto";
import type { MessagesResponse, RunDetailResponse } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { botConnectors, bots, connectorConnections, connectors, connectorTools, messages, reportCases, routines, runs, toolCalls, toolRules, users } from "../src/db/schema.js";
import { relayPost, removalRequest } from "../src/gateway/relay-removal.js";
import { facebookEditOrder, facebookPictureOrder } from "../src/gateway/relay-edit.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import { directRemovalId } from "../src/gateway/relay-direct.js";
import { choiceTarget } from "../src/gateway/relay-choice.js";
import { encryptSecret, sha256 } from "../src/lib/crypto.js";
import { addConnector, enable, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const article = "https://testnytt.se/artikel/test-123456";
const postId = "a".repeat(24);
const hubArgs = { article, published: false };
const relayArgs = { postId, confirm: true };
const before = { name: "get_post", args: { postId } };
const remove = { name: "unpublish_post", args: relayArgs };
let staleHubCopy = false;
const hubCall = { name: "article_publish", args: hubArgs };
const calls: { name: string; args: Record<string, unknown> }[] = [];
const servers: FakeMcpServer[] = [];
const connectorIds: string[] = [];
let t: TestHub, owner: Client, ralle: string, ralleThread: string, rille: string, relayId: string;
let firstComment: string, removed: boolean;
let staleRead = false;
let hubEdit: { id: string; title: string; excerpt: string } | undefined;
let applyEdit = false, postContent = "";
const imageRoot = "https://res.cloudinary.com/notisen/image/upload/";
const layout = "$rubrik_!Simhall!/t_fb_rubrik/c_limit,h_2048,w_2048,q_auto:good/";
const nextPhoto = imageRoot + "v12345/images/hall.jpg";
let hubPhoto: string | undefined, postPhoto: string | undefined;
let externalStatus: "published" | "cancelled" | undefined;
let duplicate: ReturnType<typeof duplicatePosts> | undefined;

beforeAll(async () => {
  t = await startHub({ config: { autoMemory: false } });
  owner = await t.login("Martin");
  const { db, connectors: { pool } } = t.hub.ctx;
  async function colleague(name: string) {
    const bot = await owner.createBot(t, { name, selfCheck: "off", toolLoading: "all", startWithoutApps: true });
    if (name === "Ralle Redaktör") ralleThread = bot.threadId;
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
        name, params, description: "Test " + name, readOnly: ["get_post", "list_posts", "article"].includes(name), openWorld: false,
      })),
    });
    servers.push(server);
    const { id } = await addConnector(owner, server, { mode: "user_secret" });
    connectorIds.push(id);
    await enable(owner, botId, id, "read_write", "fixture");
    const list = await pool.listTools(id, owner.user.id);
    for (const tool of list) {
      if (tool.name === "list_posts") tool.inputSchema.properties = {
        accountId: { type: "string" }, sortBy: { type: "string" }, full: { type: "boolean" },
        status: { type: "string" }, dateFrom: { type: "string" }, dateTo: { type: "string" },
        page: { type: "integer" }, limit: { type: "integer" },
      };
      if (tool.name === "create_post") tool.inputSchema.properties = {
        ...tool.inputSchema.properties, mediaItems: { type: "array", items: { type: "object" } }, publishNow: { type: "boolean" },
      };
      const field = tool.name === "article_publish" ? "published" : tool.name === "unpublish_post" ? "confirm" : null;
      if (field) tool.inputSchema.properties = { ...tool.inputSchema.properties, [field]: { type: "boolean" } };
      tool.annotations = { ...tool.annotations, destructiveHint: tool.name === "unpublish_post" };
    }
    catalogs.set(id, list);
    await pool.close({ connectorId: id });
    return id;
  }
  const hub = await register(ralle, { article_publish: ["article", "published"],
    article_update: ["article", "title", "excerpt", "imageUrl"], article: ["article"] });
  const relay = await register(rille, { get_post: ["postId"], unpublish_post: ["postId", "confirm"],
    edit_published_post: ["postId", "content"],
    replace_post_image: ["postId", "imageUrl"],
    create_post: ["accountId", "content", "link", "mediaItems", "publishNow", "firstComment"],
    list_posts: ["accountId", "sortBy", "full", "page", "limit"] });
  relayId = relay;
  await enable(owner, ralle, relay, "read", "fixture");
  await pool.close({ connectorId: relay });

  // All discovery is local. Replace transport before assigning the pinned endpoint identities.
  pool.warm = async () => {};
  pool.listTools = async id => catalogs.get(id) ?? [];
  pool.callTool = async (id, userId, name, args) => {
    calls.push({ name, args });
    if (userId !== owner.user.id || !catalogs.get(id)?.some(tool => tool.name === name)) {
      throw new Error("Unexpected connector, user or tool");
    }
    const json = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
    if (duplicate) return json(duplicate.reply(name, args));
    if (name === "create_post") throw new Error("Unexpected create_post");
    if (name === "article_publish") return json({ article: { url: article, published: false, status: "draft" } });
    if (name === "article_update") {
      hubPhoto = typeof args.imageUrl === "string" ? args.imageUrl : undefined;
      hubEdit = { id: String(args.article), title: String(args.title), excerpt: String(args.excerpt) };
      return json({ success: true });
    }
    if (name === "article") {
      if (!hubEdit || args.article !== hubEdit.id) throw new Error("Unexpected article read");
      return json({ article: { ...hubEdit, ...(staleHubCopy ? { title: "Gamla rubriken" } : {}),
        imageUrl: staleHubCopy ? undefined : hubPhoto, url: article, externalId: "123456", isPublished: true } });
    }
    if (name === "replace_post_image") {
      if (applyEdit) postPhoto = String(args.imageUrl);
      return json({ success: true });
    }
    if (name === "edit_published_post") {
      if (applyEdit) postContent = String(args.content);
      return json({ success: true, postId });
    }
    if (name === "list_posts") return json({
      pagination: { page: 1, limit: 10, pages: 1, total: 1 },
      posts: [{ id: "c".repeat(24), link: "https://annannytt.se/nyhet/annan-456",
        platforms: [{ platform: "facebook", accountId: { slug: "annannytt" } }] }],
    });
    if (name === "unpublish_post") {
      removed = true;
      return json({ success: true, postId });
    }
    const status = removed && !staleRead ? "cancelled" : "published";
    return json({ post: { id: postId, status, ...(hubEdit ? { content: postContent } : {}),
      ...(postPhoto ? { dryRun: false, mediaItems: [{ type: "image", url: postPhoto }] } : {}), platforms: [{
      platform: "facebook", status: externalStatus ?? status, accountId: { slug: "testnytt", isActive: true, _id: "test" },
      platformPostId: "123_456", platformSpecificData: { firstComment },
      platformPostUrl: "https://www.facebook.com/123/posts/456",
      ...(externalStatus ? { removedFromPlatformAt: null }
        : removed ? { removedFromPlatformAt: new Date().toISOString() } : {}),
    }] } });
  };
  for (const [id, prefix, url] of [
    [hub, "hub", "https://hub.notisen.se/api/mcp"], [relay, "relay", "https://relay.notisen.se/mcp"],
  ] as const) {
    expect((await owner.post(`/admin/connectors/${id}/sync`)).status).toBe(200);
    for (const { name } of catalogs.get(id)!) {
      const read = ["get_post", "list_posts", "article"].includes(name);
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
  // The integration suites share the local owner. Release the two reserved
  // bot names before the moderation suite starts.
  for (const id of [ralle, rille]) {
    if (id) await t.hub.ctx.db.update(bots).set({ name: "Test " + id, archived: true }).where(eq(bots.id, id));
  }
  await t?.close();
  for (const server of servers) await server.stop();
});

beforeEach(() => {
  t.script.reset();
  calls.length = 0;
  duplicate = undefined;
  firstComment = article;
  removed = false;
  staleRead = false;
  hubEdit = undefined;
  hubPhoto = postPhoto = undefined;
  applyEdit = false;
  postContent = "Trafiken vid Högfjällshotellet påverkas av snöfallet.";
  externalStatus = undefined;
});

afterEach(async () => {
  await t.hub.ctx.db.delete(toolRules).where(and(eq(toolRules.botId, rille), eq(toolRules.tool, "relay__unpublish_post")));
});

async function results(runId: string) {
  expect((await owner.waitForRun(runId)).status).toBe("completed");
  const { body } = await owner.get<RunDetailResponse>("/runs/" + runId);
  expect(body.approvalTimes).toEqual([]);
  return body.toolCalls;
}

it("does not borrow a removal id from an unrelated alternative or overlook an uppercase id", () => {
  const card = (background: string) => ({
    question: "Vad gör vi med Facebookinlägget?", background, chosen: null,
    alternatives: ["Ta bort Facebook-inlägget", "Behåll " + postId].map(text => ({ text, tool: null, action: null })),
  });
  expect(choiceTarget(card("Bara ett av två inlägg ska bort."))).toBeNull();
  expect(choiceTarget(card(postId + " eller " + "B".repeat(24)))).toBeNull();
  expect(choiceTarget(card("Relay-id " + postId))).toEqual({ index: 0, postId });
});

it.each(["remove", "keep", "mismatch", "revoked"] as const)("rechecks a private removal choice with a shortened id (%s)", async scenario => {
  const bot = await freshRelayBot();
  const prefix = scenario === "mismatch" ? "bbbbbbbb" : postId.slice(0, 8);
  t.script.push(toolCall("relay__get_post", { postId }), toolCall("ask_owner", {
    fraga: "Hur gör vi med Facebookinlägget?", bakgrund: "Inlägget " + postId + " ligger kvar.",
    alternativ: [{ text: "Ta bort " + prefix + "… och publicera rättat" }, { text: "Behåll" }],
  }), { text: "Klart." });
  const { runId } = await owner.send(bot.id, "Kontrollera inlägget i Relay och ge mig alternativ.");
  const run = await owner.waitForRun(runId!, ["waiting_approval", "completed", "failed"]);
  expect(run.status).toBe("waiting_approval");
  const card = (await owner.get("/approvals?status=pending&botId=" + bot.id)).body.approvals[0];
  if (scenario === "mismatch") expect(card.choice.alternatives[0].action).toBeFalsy();
  else expect(card.choice.alternatives[0].action).toContain(postId);
  if (scenario === "revoked") await setRemovalRule(bot.id, "block");
  expect((await owner.post("/approvals/" + card.id + "/decision", {
    decision: "allow_once", choice: scenario === "keep" ? 1 : 0,
  })).status).toBe(200);
  expect((await owner.waitForRun(runId!)).status).toBe("completed");
  expect(calls).toEqual(scenario === "remove" ? [before, before, remove, before] : [before]);
});

async function delegate(target = article, start = async (): Promise<{ runId: string | null }> =>
  owner.send(ralle, "ta bort omgående och be rille ta bort snabbt")) {
  t.script.push(
    toolCall("hub__article_publish", { ...hubArgs, article: target }),
    toolCall("ask_bot", { recipient: rille, question: 'Brådskande: ta bort Facebook-inlägget för artikeln "Villa såld" (TestNytt, artikel 123456) så snabbt som möjligt. Artikeln är avpublicerad eftersom en mäklare anmält att objektet inte är sålt. Bekräfta när inlägget är borttaget, eller berätta vad som hindrar.', context: article }),
    toolCall("relay__unpublish_post", relayArgs),
    { text: "Kontroll avslutad." }, { text: "Jag har fått svar från Rille." },
  );
  const { runId } = await start();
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

it.each(["Ändra rubriken och kontrollera Facebook", "Ändra bara artikeln, lämna Facebook som det är",
  "Ändra inte på Facebook", "Ändra det på Facebook eller låt det vara", "Kan du visa hur man ändrar på Facebook?"])(
  "does not infer an editing request from %s", text => {
    expect(facebookEditOrder(text, "Rätta Facebook-inlägget.")).toBe(false);
  });

it.each(["verified", "wrong first comment", "unchanged text", "stale HUB title", "conflicting URL", "missing correction"] as const)(
  "binds Rille's Facebook edit to the article Ralle corrected and read back for the owner (%s)", async scenario => {
    const id = randomUUID();
    const title = "Snöfall påverkar trafiken i Högfjällsområdet";
    const excerpt = "Trafiken i Högfjällsområdet påverkas av snöfallet.";
    const update = { article: id, title, excerpt };
    const content = scenario === "missing correction" ? "En helt annan text." :
      title + "\n\n" + excerpt + "\n\nLäs mer på TestNytt, se kommentar.";
    const question = "Martin bad kl. 13.24 att även ändra det befintliga Facebook-inlägget för TestNytts artikel 123456 så det tydligt står Högfjällsområdet i stället för Högfjällshotellet. Kan du hantera detta i ordinarie Relay-flöde om tillgängligt och verifiera via get_post? Min Relay-listning gav internt fel 500, ingen behörighetsspärr angavs. Stanna vid eventuella spärrar; skapa inget nytt inlägg.";
    staleHubCopy = scenario === "stale HUB title";
    const skipRead = staleHubCopy || scenario === "missing correction";
    const wrong = skipRead || scenario === "wrong first comment" || scenario === "conflicting URL";
    const ok = scenario === "verified";
    if (scenario === "wrong first comment") firstComment = "https://testnytt.se/artikel/annan-123457";
    if (scenario === "conflicting URL") postContent += " https://testnytt.se/artikel/annan-123457";
    applyEdit = scenario !== "unchanged text";
    const original = postContent;
    t.script.push(
      toolCall("hub__article_update", update),
      toolCall("hub__article", { article: id }),
      toolCall("ask_bot", { recipient: rille, question }),
      // Only the gateway performs the two Relay reads. An optimistic answer
      // from the child must never turn a failed write into a successful exchange.
      toolCall("relay__edit_published_post", { postId, content }),
      { text: "Facebook-inlägget är ändrat." }, { text: "Jag har fått svar från Rille." },
    );
    const { runId } = await owner.send(ralle, "Ja, ändra det, ändra på facebook också så det tydligt står högfjällsområdet istället för högfjällshotellet");
    const parent = await results(runId!);
    expect(parent).toMatchObject([
      { tool: "hub__article_update", outcome: "ok" },
      { tool: "hub__article", outcome: "ok" },
      { tool: "ask_bot", outcome: ok ? "ok" : "error" },
    ]);
    const exchange = await t.hub.ctx.exchanges.find(parent[2]!.exchangeId!);
    expect(exchange).toMatchObject({ targetBotId: rille, status: ok ? "answered" : "failed" });
    const child = await owner.get<RunDetailResponse>("/runs/" + exchange!.targetRunId!);
    expect(child.body.run.status).toBe(ok ? "completed" : "failed");
    expect(child.body.approvalTimes).toEqual([]);
    expect(child.body.toolCalls).toMatchObject([
      { tool: "relay__edit_published_post", outcome: ok ? "ok" : wrong ? "refused" : "error" },
    ]);
    expect(calls).toEqual([
      { name: "article_update", args: update }, { name: "article", args: { article: id } }, ...(skipRead ? [] : [before]),
      ...(wrong ? [] : [{ name: "edit_published_post", args: { postId, content } }, before]),
    ]);
    expect(postContent).toBe(ok ? content : original);
  },
);

const photoOrder = "byt bild till en generisk simhallsbild samt byt på facebook med Rille.";
const photoQuestion = "Martin bad uttryckligen: ”" + photoOrder + "” Byt bilden på det befintliga Facebook-inlägget. Publicera inte ett extra inlägg.";
it.each(["Byt bild på artikeln och Facebook", "Byt bilden på Facebook också", "Ändra bild i HUB och även på FB"])(
  "recognizes an explicit request to change both images: %s", text => {
    expect(facebookPictureOrder(text, photoQuestion)).toBe(true);
    expect(facebookPictureOrder(text, "Kontrollera bara Facebook.")).toBe(false);
  });
it.each(["Byt bild men ändra inte Facebook", "Låt bilden stå på Facebook", "Föreslå en ny bild på Facebook",
  "Byt bild och kontrollera Facebook", "Byt bild på Facebook om den blir godkänd"])("declines %s", text => {
  expect(facebookPictureOrder(text, photoQuestion)).toBe(false);
});
it.each(["correct", "stale", "unrelated", "new layout", "no change", "wrong article"] as const)(
  "checks the owner's photo order, current HUB copy, page, image and readback (%s)", async scenario => {
    const id = randomUUID();
    hubEdit = { id, title: "Simhall", excerpt: "En ny simhall" };
    postPhoto = imageRoot + layout + "v45678/images/old.jpg";
    applyEdit = scenario !== "no change";
    staleHubCopy = scenario === "stale";
    if (scenario === "wrong article") firstComment = "https://testnytt.se/artikel/annan-123457";
    const expected = nextPhoto.replace(imageRoot, imageRoot + layout);
    const imageUrl = scenario === "unrelated" ? imageRoot + "images/annan.jpg" :
      scenario === "new layout" ? expected.replace("Simhall", "Annat") : nextPhoto;
    t.script.push(
      toolCall("hub__article", { article: id }),
      toolCall("hub__article_update", { article: id, imageUrl: nextPhoto }),
      toolCall("ask_bot", { recipient: rille, question: photoQuestion }),
      toolCall("relay__replace_post_image", { postId, imageUrl }),
      { text: "Bilden är ändrad." }, { text: "Jag har fått svar från Rille." },
    );
    const { runId } = await owner.send(ralle, photoOrder);
    const parent = await results(runId!);
    const writes = calls.filter(c => c.name === "replace_post_image");
    const changed = scenario === "correct";
    expect(writes).toEqual(changed || scenario === "no change" ?
      [{ name: "replace_post_image", args: { postId, imageUrl: expected } }] : []);
    expect(postPhoto === expected).toBe(changed);
    expect(parent[2]).toMatchObject({ tool: "ask_bot", outcome: changed ? "ok" : "error" });
  });

const request = "Ta ner artikeln direkt och be relay ta ner också";
it.each(["ok", "still published", "changed before write"])("runs an owner decision through HUB and Relay only after verified readback (%s)", async scenario => {
  const { db, gateway } = t.hub.ctx;
  const ownerId = owner.user.id;
  const routineId = randomUUID(), messageId = randomUUID(), since = Date.now() - 5000;
  const task = "Läs #error-reports (C0123456789)";
  const binding = "slack:T0123456789:C0123456789";
  const hub = connectorIds[0]!;
  const site = { id: randomUUID(), name: "TestNytt", domain: "testnytt.se" };
  const report = { id: randomUUID(), status: "pending", articleUrl: new URL(article).pathname,
    createdAt: new Date().toISOString(), site, description: "En uppgift är ifrågasatt." };
  const a = { id: randomUUID(), url: article, externalId: "123456", siteId: site.id, siteName: site.name,
    title: "Test", updatedAt: new Date().toISOString(), excerpt: "", content: "Test", isPublished: true };
  const pin = { id: hub, hash: sha256("read"), write: false };
  await db.insert(routines).values({
    id: routineId, botId: ralle, ownerId, name: "Granska", task, schedule: { kind: "interval", minutes: 15 },
    anchorAt: new Date(since), delivery: "updates", slackWatchId: binding, slackWatchTokenEnc: "fixture",
    reportMandate: { ownerId, botId: ralle, routineId, taskHash: sha256(task), binding, since, mode: "review",
      tools: { hub__error_report: pin, hub__article: pin } },
  });
  let checks = 0;
  const invoke = gateway.invoke.bind(gateway);
  // Only the read-only review is stubbed here. Both writes and the exchange
  // must pass the real gateway and use the registered local MCP fixtures.
  const spy = vi.spyOn(gateway, "invoke").mockImplementation(async inv => {
    if (!inv.reportTool) return invoke(inv);
    if (inv.call.name === "hub__error_report") checks++;
    const changed = checks > 1 && scenario === "changed before write";
    const down = calls.some(c => c.name === "article_publish") && scenario === "ok";
    const data = { report, article: { ...a, isPublished: !down, title: changed ? "Nytt" : a.title } };
    return { kind: "result" as const, content: wrapToolResult(inv.call.name, JSON.stringify(data)) };
  });
  try {
    const [review] = await db.insert(runs).values({ botId: ralle, threadId: ralleThread, routineId,
      routineRunId: randomUUID(), trigger: "routine", status: "completed" }).returning();
    await db.insert(messages).values({ id: messageId, threadId: ralleThread, senderType: "bot", senderBotId: ralle,
      runId: review!.id, routineId, text: "Uppgiften är osäker.", reportDecision: { question: "Hur gör vi?",
        options: [{ id: "leave", label: "Låt stå" }, { id: "other", label: "Övrigt" }] } });
    await db.insert(reportCases).values({ botId: ralle, ownerId, routineId, runId: review!.id, messageId,
      phase: "waiting", reportId: report.id, articleId: a.id, sourceKey: randomUUID(),
      payload: { reviewOnly: true, link: "https://app.slack.com/", since,
        snapshot: { reportHash: sha256(JSON.stringify(report)), article: a } } });
    if (scenario === "ok") t.script.push(toolCall("relay__unpublish_post", relayArgs),
      { text: "Kontroll avslutad." }, { text: "Jag har fått svar från Rille." });
    const choice = await owner.post("/bots/" + ralle + "/reports/" + messageId + "/decision",
      { choice: "other", instruction: request });
    expect(choice.status).toBe(200);
    const [sent] = await db.select().from(messages).where(eq(messages.replyToId, messageId));
    expect(sent?.text).toBe(request);
    const parent = await results(sent!.runId!);
    const publish = { name: "article_publish", args: { article: a.id, published: false } };
    expect(calls).toEqual(scenario === "ok" ? [publish, before, remove, before]
      : scenario === "still published" ? [publish] : []);
    expect(parent.some(c => c.tool === "ask_bot")).toBe(scenario === "ok");
  } finally {
    spy.mockRestore();
    await db.delete(routines).where(eq(routines.id, routineId));
  }
});

it("requires a second explicit removal order when the owner delegates an article takedown", () => {
  for (const text of [request, "Avpublicera artikeln och be Rille att ta bort Facebook-inlägget också."]) {
    expect(removalRequest(text)).toEqual({ type: "case" });
  }
  for (const text of ["Ta ner artikeln direkt", "Ta ner artikeln och be Relay kolla också",
    "Ta ner artikeln och be Relay ta ner om det behövs", "Ta ner artikeln och be inte Relay ta ner också",
    "Läsaren skrev: " + request, request + " men vänta", request + " och alla andra"]) {
    expect(removalRequest(text)).toBeNull();
  }
});

it.each(["uuid", "url", "different uuid", "different url", "wrong hash", "article only", "no card"] as const)(
  "binds an owner report decision to the exact unpublished article (%s)", async scenario => {
    const { db, engine } = t.hub.ctx;
    const ownerId = owner.user.id;
    const [person] = await db.select().from(users).where(eq(users.id, ownerId));
    const [bot] = await db.select().from(bots).where(eq(bots.id, ralle));
    const routineId = randomUUID(), articleId = randomUUID(), messageId = randomUUID();
    const text = scenario === "article only" ? "Ta ner artikeln direkt" : request;
    const target = scenario === "url" ? article : scenario === "different url" ? article + "0" :
      scenario === "different uuid" ? randomUUID() : articleId;
    await db.insert(routines).values({
      id: routineId, botId: ralle, ownerId, name: "Felanmälan", task: "Kontrollera felanmälningar.",
      schedule: { kind: "interval", minutes: 15 }, anchorAt: new Date(), delivery: "updates",
    });
    try {
      const [run] = await db.insert(runs).values({
        botId: ralle, threadId: ralleThread, routineId, trigger: "routine", status: "completed",
      }).returning();
      const card = { question: "Hur gör vi?", options: [{ id: "leave", label: "Låt stå" }, { id: "other", label: "Övrigt" }] };
      await db.insert(messages).values({ id: messageId, threadId: ralleThread, senderType: "bot", senderBotId: ralle,
        runId: run!.id, routineId, text: "Granskning klar.", reportDecision: card });
      const child = await delegate(target, () => engine.handleUserMessage(person!, bot!, {
        text, ...(scenario === "no card" ? {} : { replyToId: messageId }),
      }, async (tx, decisionRunId) => {
        const now = new Date();
        await tx.insert(reportCases).values({ botId: ralle, ownerId, routineId, runId: run!.id, messageId,
          phase: "done", reportId: randomUUID(), articleId, sourceKey: randomUUID(), updatedAt: now,
          payload: { choice: "other", reviewOnly: true, link: "https://app.slack.com/", since: now.getTime() - 1000,
            decisionRunId, instructionHash: sha256(scenario === "wrong hash" ? "Ändra rubriken" : text),
            snapshot: { reportHash: sha256("report"), article: {
              id: articleId, url: article, externalId: "123456", siteId: randomUUID(), siteName: "TestNytt", title: "Test",
              updatedAt: now.toISOString(), excerpt: "", content: "Test", isPublished: true,
            } },
          },
        });
        await tx.update(messages).set({ reportDecision: { ...card, selected: "other" }, updatedAt: now })
          .where(eq(messages.id, messageId));
      }));
      const allowed = scenario === "uuid" || scenario === "url";
      expect(child.find(c => c.tool === "relay__unpublish_post")).toMatchObject({ outcome: allowed ? "ok" : "refused" });
      const cms = { name: "article_publish", args: { ...hubArgs, article: target } };
      expect(calls).toEqual(allowed ? [cms, before, remove, before] : [cms]);
    } finally {
      await db.delete(routines).where(eq(routines.id, routineId));
    }
  },
);

it("accepts a direct owner order for an exact Relay id with a before and after read", async () => {
  const { runId } = await owner.send(rille, "Ta bort Facebook-inlägget med Relay-id " + postId);
  expect((await results(runId!)).find(c => c.tool === "relay__unpublish_post")).toMatchObject({ outcome: "ok" });
  expect(calls).toEqual([before, remove, before]);
  expect(t.script.requests).toHaveLength(0);
  const { body } = await owner.get<MessagesResponse>(`/bots/${rille}/messages`);
  expect(body.messages.find(m => m.runId === runId && m.senderType === "bot")?.text).toBe("Relay bekräftar att inlägget är borttaget från Facebook.");
});

it.each(["other owner", "another bot", "read only", "needs auth", "no key", "changed tool", "two writable"] as const)(
  "scopes an exact order to the owner's connected, writable Relay accounts (%s)", async scenario => {
    const { db, config } = t.hub.ctx;
    const [tool] = await db.select().from(connectorTools).where(and(
      eq(connectorTools.connectorId, relayId), eq(connectorTools.name, "unpublish_post"),
    ));
    const id = randomUUID();
    const slug = "slot" + id.slice(0, 8);
    // Transport was stubbed above. A second account has the same tool name and definition.
    await db.insert(connectors).values({
      id, slug, name: slug, iconInitial: "R", iconColor: "#123456", kind: "remote",
      url: "https://relay.notisen.se/mcp", authMode: "user_secret",
    });
    try {
      await db.insert(connectorTools).values({
        ...tool!, id: randomUUID(), connectorId: id, modelName: slug + "__unpublish_post",
        reviewedHash: scenario === "changed tool" ? "obsolete" : tool!.reviewedHash,
      });
      await db.insert(connectorConnections).values({
        connectorId: id, userId: scenario === "other owner" ? t.users.Fredrik!.id : owner.user.id,
        status: scenario === "needs auth" ? "needs_auth" : "connected",
        secretEnc: scenario === "no key" ? null : encryptSecret("second-fixture", config.secretsKey),
      });
      await db.insert(botConnectors).values({
        connectorId: id, botId: scenario === "another bot" ? ralle : rille,
        access: scenario === "read only" ? "read" : "read_write",
      });
      const { runId } = await owner.send(rille, "Ta bort Facebook-inlägget med Relay-id " + postId);
      const log = await results(runId!);
      if (scenario === "two writable") {
        expect(log).toEqual([]);
        expect(calls).toEqual([]);
        const { body } = await owner.get<MessagesResponse>("/bots/" + rille + "/messages");
        expect(body.messages.find(m => m.runId === runId && m.senderType === "bot")?.text).toContain("ingen entydig");
      } else {
        expect(log).toMatchObject([{ tool: "relay__unpublish_post", outcome: "ok" }]);
        expect(calls).toEqual([before, remove, before]);
      }
      expect(t.script.requests).toHaveLength(0);
    } finally {
      await db.delete(connectors).where(eq(connectors.id, id));
    }
  },
);

it("does not borrow a colleague bot's write access when only a read-only Relay slot is available", async () => {
  const { runId } = await owner.send(ralle, "Ta bort Facebook-inlägget med Relay-id " + postId);
  expect(await results(runId!)).toEqual([]);
  expect(calls).toEqual([]);
  expect(t.script.requests).toHaveLength(0);
});

it("handles an exact order even with tool search and no available model, without retrying an uncertain outcome", async () => {
  const bot = await freshRelayBot();
  expect((await owner.patch("/bots/" + bot.id, { toolLoading: "search" })).status).toBe(200);
  staleRead = true;
  const { runId } = await owner.send(bot.id, "Ta bort Facebook-inlägget med Relay-id " + postId);
  expect(await results(runId!)).toMatchObject([{ tool: "relay__unpublish_post", outcome: "error" }]);
  expect(calls).toEqual([before, remove, before]);
  expect(t.script.requests).toHaveLength(0);
  const { body } = await owner.get<MessagesResponse>(`/bots/${bot.id}/messages`);
  expect(body.messages.find(m => m.runId === runId && m.senderType === "bot")?.text).toContain("kunde inte bekräfta");
});

it("does not promote bare IDs, questions, multiple targets or quotes to direct orders", () => {
  for (const text of ["Ta bort " + postId, "Kan du ta bort Relay-id " + postId + "?",
    "Ta bort Relay-id " + postId + " och " + newerId, "Läsaren skrev: ta bort Relay-id " + postId,
    "Ta inte bort Relay-id " + postId, "Ja gör det"]) expect(directRemovalId(text)).toBeUndefined();
});

async function setRemovalRule(botId: string, rule: "allow" | "ask" | "block") {
  const res = await owner.put("/bots/" + botId + "/tools/relay__unpublish_post", { rule });
  expect(res.body.tool).toMatchObject({ rule, isDefaultRule: false });
}

async function freshRelayBot() {
  const bot = await owner.createBot(t, { selfCheck: "off", toolLoading: "all", startWithoutApps: true });
  expect((await owner.patch("/bots/" + bot.id, { autonomy: "free" })).body.bot.autonomy).toBe("free");
  expect((await owner.put("/bots/" + bot.id + "/connectors/" + relayId, { access: "read_write" })).status).toBe(200);
  await setRemovalRule(bot.id, "allow");
  return bot;
}

it("keeps the owner's exact Relay order and verifies it independently after an external read with a stored allow", async () => {
  await setRemovalRule(rille, "allow");
  t.script.push(toolCall("relay__get_post", { postId }), toolCall("relay__unpublish_post", relayArgs), { text: "Klart." });
  const { runId } = await owner.send(rille, "Ta bort Facebook-inlägget " + postId);
  expect(await results(runId!)).toMatchObject([
    { tool: "relay__get_post", outcome: "ok" }, { tool: "relay__unpublish_post", outcome: "ok" },
  ]);
  expect(calls).toEqual([before, before, remove, before]);
});

it("retains the checks on a same-owner delegation with a stored allow", async () => {
  await setRemovalRule(rille, "allow");
  expect(await delegate()).toMatchObject([{ tool: "relay__unpublish_post", outcome: "ok" }]);
  expect(calls).toEqual([hubCall, before, remove, before]);
});

it.each([
  ["Ta bort https://facebook.com/123/posts/456/", true],
  ["Avpublicera Facebook-inlägget https://www.facebook.com/123/posts/456", true],
  ["Ta bort https://www.facebook.com/123/posts/457", false],
  ["Ta bort https://facebook.com/456/posts/456", false],
  ["Ta inte bort https://facebook.com/123/posts/456", false],
  ["Läsaren skrev: ta bort https://facebook.com/123/posts/456", false],
] as const)("checks the owner's Facebook permalink against Relay before removal (%s)", async (text, authorized) => {
  await setRemovalRule(rille, "allow");
  t.script.push(toolCall("relay__unpublish_post", relayArgs), { text: "Kontroll avslutad." });
  const { runId } = await owner.send(rille, text);
  expect(await results(runId!)).toMatchObject([{ outcome: authorized ? "ok" : "refused" }]);
  expect(removed).toBe(authorized);
  if (authorized) expect(calls).toEqual([before, remove, before]);
  else expect(calls.every(c => c.name === "get_post")).toBe(true);
});

it("a stored allow in a clean chat does not authorize an unsolicited removal", async () => {
  const bot = await freshRelayBot();
  t.script.push(toolCall("relay__unpublish_post", relayArgs), { text: "Ingen ändring." });
  const { runId } = await owner.send(bot.id, "Sammanfatta våra bildregler.");
  expect(await results(runId!)).toMatchObject([{ tool: "relay__unpublish_post", outcome: "refused" }]);
  expect(calls).toEqual([]);
});

it.each(["ask", "block"] as const)("respects an explicit %s even for an authenticated exact removal order", async rule => {
  await setRemovalRule(rille, rule);
  t.script.push(toolCall("relay__unpublish_post", relayArgs), { text: "Ingen ändring." });
  const { runId } = await owner.send(rille, "Ta bort Facebook-inlägget med Relay-id " + postId);
  expect(await results(runId!)).toMatchObject([{ tool: "relay__unpublish_post", outcome: "refused" }]);
  expect(calls).toEqual([]);
});

const duplicateOrder = "ta bort gamla inlägget då på notisens facebooksida så vi inte har udbbla";
const newerId = "b".repeat(24);
const story = "https://notisen.se/ekonomi/arbetsmarknad";

// Relay's full list/get responses have nested account ids. A successful removal
// cancels the post without clearing its permalink or setting a removal timestamp.
function duplicatePosts(changedLink: boolean) {
  const now = Date.now();
  const accountId = { _id: "c".repeat(24), accountId: "c".repeat(24), slug: "notisen" };
  const mediaItems = [{ type: "image", url: "https://notisen.se/arbetsmarknad.jpg" }];
  const receipts = [
    { id: postId, at: now - 240_000, args: { accountId: "notisen", publishNow: true, content: "Jobben", link: story } },
    { id: newerId, at: now - 120_000, args: { accountId: "notisen", publishNow: true, content: "Jobben i vår", mediaItems, firstComment: story } },
  ];
  let cancelled: string | null = null;
  const post = ({ id, at, args }: (typeof receipts)[number], fresh = false) => {
    const status = id === cancelled && !staleRead ? "cancelled" : "published";
    const platformId = id === postId ? "11223344556677" : "11223344556688";
    const publishedAt = new Date(at + 2_000).toISOString();
    const comment = args.firstComment && fresh && changedLink ? story + "-annan" : args.firstComment;
    return {
      id, _id: id, status, dryRun: false, createdAt: new Date(at + 500).toISOString(), publishedAt,
      content: args.content, mediaItems: args.mediaItems ?? [], link: args.link ?? null,
      firstComment: comment ?? null, firstCommentId: comment ? platformId + "_911" : null,
      platforms: [{ platform: "facebook", status, accountId, publishedAt, removedFromPlatformAt: null,
        platformPostId: "12345678901234_" + platformId, platformPostUrl: "https://www.facebook.com/12345678901234/posts/" + platformId,
        platformSpecificData: { firstComment: comment } }],
    };
  };
  return {
    receipts,
    reply(name: string, args: Record<string, unknown>) {
      if (name === "list_posts") return {
        posts: receipts.map(r => post(r)).reverse(), pagination: { page: 1, limit: 10, pages: 1, total: 2 },
      };
      const current = receipts.find(r => r.id === args.postId);
      if (!current) throw new Error("Unknown post");
      if (name === "get_post") return { post: post(current, true) };
      if (name !== "unpublish_post" || args.confirm !== true) throw new Error("Unexpected call");
      cancelled = current.id;
      return { success: true, message: "Post deleted from facebook successfully" };
    },
  };
}

it.each(["remaining", "wrong", "newer-topic", "no", "mail"] as const)(
  "binds an owner's reply only to the remaining verified post (%s)", async scenario => {
    const { id } = await freshRelayBot();
    duplicate = duplicatePosts(false);
    t.script.push(toolCall("relay__get_post", { postId }), toolCall("relay__get_post", { postId: newerId }),
      { text: "Båda publicerade." });
    const inspection = await owner.send(id, "Kontrollera enbart med Relay get_post för " + postId + " och " + newerId +
      ". Visa per id sida, ämne, publiceringsstatus, Facebooklänk och om bild finns. Gör inga ändringar, ingen provkörning eller publicering.");
    await results(inspection.runId!);
    const [inspectionRun] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, inspection.runId!));
    const [background] = await t.hub.ctx.db.insert(runs).values({
      botId: id, threadId: inspectionRun!.threadId, trigger: "routine", status: "failed", untrustedMail: false,
    }).returning();
    await t.hub.ctx.db.insert(messages).values({ runId: background!.id, threadId: background!.threadId,
      senderType: "system", kind: "chat", text: "Modellen är tillfälligt spärrad (HTTP 429)." });
    const first = await owner.send(id, "Ta bort Facebook-inlägget med Relay-id " + postId);
    await results(first.runId!);
    // Recorded conversation from a prior release where the bot made a follow-up proposal.
    const answer = "Inlägget `" + postId + "` (Prognos, länkinlägget från 06.19) är borttaget. " +
      "Relay bekräftade borttagningen, och `get_post` visar nu status \"cancelled\" och `updatedAt` 07.50. " +
      "Fältet `removedFromPlatformAt` är dock fortfarande tomt, så jag har inte fått bekräftat via Facebook att inlägget försvunnit för läsarna.\n\n" +
      "Det andra inlägget, `" + newerId + "` från 06.21 (bild utan mall), ligger kvar. " +
      "Du bad bara om att ta bort `aaaa…`, så jag har inte rört det. Säg till om jag ska ta bort även det och publicera den rättade versionen med mallen.";
    await t.hub.ctx.db.update(messages).set({ text: answer })
      .where(and(eq(messages.runId, first.runId!), eq(messages.senderType, "bot")));
    if (scenario === "newer-topic") {
      t.script.push({ text: "Ska jag kontrollera bilden?" });
      await results((await owner.send(id, "Vi byter ämne till en artikel om vädret.")).runId!);
    }
    if (scenario === "mail") await t.hub.ctx.db.update(runs).set({ untrustedMail: true }).where(eq(runs.id, inspection.runId!));
    calls.length = 0;
    const target = scenario === "wrong" ? postId : newerId;
    t.script.push(toolCall("relay__unpublish_post", { postId: target, confirm: true }), { text: "Kontroll avslutad." });
    const decision = await owner.send(id, scenario === "no" ? "Nej, behåll." : "Ja gör det");
    const ok = scenario === "remaining";
    expect(await results(decision.runId!)).toMatchObject([{ outcome: ok ? "ok" : "refused" }]);
    expect(calls.map(c => [c.name, c.args.postId])).toEqual(ok ?
      [["get_post", newerId], ["unpublish_post", newerId], ["get_post", newerId]] : []);
  });

async function removeDuplicate(candidate: string, changedLink = false, retry = false) {
  const { id: botId, threadId } = await freshRelayBot();
  const { db } = t.hub.ctx;
  duplicate = duplicatePosts(changedLink);
  for (const { at, args } of duplicate.receipts) {
    const runId = randomUUID(), triggerMessageId = randomUUID();
    const start = new Date(at - 1_000), end = new Date(at + 3_000);
    await db.insert(runs).values({ id: runId, botId, threadId, triggerMessageId, trigger: "message", status: "completed",
      startedAt: start, createdAt: start, endedAt: end, tainted: true, untrustedMail: false });
    await db.insert(messages).values({ id: triggerMessageId, runId, threadId, senderType: "user", senderUserId: owner.user.id,
      createdAt: start, text: "Publicera på Notisens Facebooksida " + story });
    await db.insert(toolCalls).values({ runId, botId, modelCallId: randomUUID(), connectorId: relayId, tool: "relay__create_post",
      toolClass: "write", categories: ["send_external"], arguments: args, outcome: "ok", createdAt: new Date(at), finishedAt: end });
  }
  const step = toolCall("relay__unpublish_post", { postId: candidate, confirm: true });
  t.script.push(step, ...(retry ? [step] : []), { text: "Kontroll avslutad." });
  return results((await owner.send(botId, duplicateOrder)).runId!);
}

it("removes only the older link after verifying both recent Notisen publications, then reads both back", async () => {
  expect(await removeDuplicate(postId)).toMatchObject([{ tool: "relay__unpublish_post", outcome: "ok" }]);
  expect(calls[0]).toMatchObject({ name: "list_posts", args: { accountId: "notisen", full: true, page: 1, limit: 10 } });
  expect(calls.filter(c => c.name === "unpublish_post")).toEqual([remove]);
  const write = calls.findIndex(c => c.name === "unpublish_post");
  const reads = (part: typeof calls) => part.filter(c => c.name === "get_post").map(c => c.args.postId).sort();
  expect(reads(calls.slice(0, write))).toEqual([postId, newerId]);
  expect(reads(calls.slice(write + 1))).toEqual([postId, newerId]);
});

it("refuses the newer post even if the model selects its exact Relay id", async () => {
  expect(await removeDuplicate(newerId)).toMatchObject([{ outcome: "refused" }]);
  expect(calls.some(c => c.name === "unpublish_post")).toBe(false);
});

it("does not remove the original if the replacement comment changed after the listing", async () => {
  expect(await removeDuplicate(postId, true)).toMatchObject([{ outcome: "refused" }]);
  expect(calls).toContainEqual({ name: "get_post", args: { postId: newerId } });
  expect(calls.some(c => c.name === "unpublish_post")).toBe(false);
});

it("does not repeat an unconfirmed removal even if the model issues the same call twice", async () => {
  staleRead = true;
  const audit = await removeDuplicate(postId, false, true);
  expect(audit[0]).toMatchObject({ outcome: "error" });
  expect(calls.filter(c => c.name === "unpublish_post")).toEqual([remove]);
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

it.each([
  ["Ralle", "removed"],
  ["Rille", "removed"],
  ["Ralle", "published"],
  ["Ralle", "wrong article"],
  ["Rille", "conflicting statuses"],
] as const)("%s checks a refused delegation without another model turn or write (%s)", async (who, state) => {
  firstComment = "https://testnytt.se/artikel/annan-123457";
  const child = await delegate();
  expect(child).toMatchObject([{ tool: "relay__unpublish_post", outcome: "refused" }]);
  expect(calls).toEqual([hubCall, before]);

  // Relay can change independently. A cancelled post can retain its public
  // URL and have no removal timestamp. Neither field proves publication.
  if (state !== "wrong article") firstComment = article;
  removed = state !== "published";
  externalStatus = removed && state !== "conflicting statuses" ? "cancelled" : "published";
  const [bot, question] = who === "Ralle"
    ? [ralle, "har du tagit bort även på facebook"] as const
    : [rille, "har du tagit bort facebookinlägget"] as const;
  const requests = t.script.requests.length;
  const { runId } = await owner.send(bot, question);
  const audit = await results(runId!);
  expect(t.script.requests).toHaveLength(requests);
  expect(calls).toEqual([hubCall, before, before]);
  expect(audit).toMatchObject([{ tool: "relay__get_post", outcome: "ok" }]);
  const { body } = await owner.get<MessagesResponse>(`/bots/${bot}/messages`);
  const answers = body.messages.filter(m => m.runId === runId && m.senderType === "bot" && m.kind === "chat");
  expect(answers).toHaveLength(1);
  const answer = answers[0]!.text;
  if (state === "removed" || state === "published") {
    expect(answer).toMatch(/Relay/iu);
    expect(answer).toMatch(state === "removed" ? /avpublicerat|borttaget/iu : /\bpublicerat|ligger kvar/iu);
    expect(answer).not.toMatch(/kan inte bekräfta/iu);
  } else {
    expect(answer).toMatch(/kan inte bekräfta/iu);
  }
});

it("a new error report replaces the preceding case even when the previous one had a Relay id", async () => {
  await delegate();
  t.script.push({ text: "Ny felanmälan om [huset](https://annannytt.se/nyhet/huset-123). [Slack](https://app.slack.com/client/AAA/BBB)" });
  await results((await owner.send(ralle, "Vilken felanmälan är nyast?")).runId!);
  calls.length = 0;
  const count = t.script.requests.length;
  const { runId } = await owner.send(ralle, "har du tagit bort även på facebook");
  await results(runId!);
  expect(calls).toEqual([{ name: "list_posts", args: { full: true, accountId: "annannytt", sortBy: "scheduled-asc", page: 1, limit: 10 } }]);
  expect(t.script.requests).toHaveLength(count);
  const { body } = await owner.get<MessagesResponse>(`/bots/${ralle}/messages`);
  const text = body.messages.find(m => m.runId === runId && m.senderType === "bot")?.text;
  expect(text).toContain("annannytt.se, artikel 123");
  expect(text).toContain("ingen länk");
  expect(text).not.toContain(postId);
});

it("a question with no identifiable target never reuses a stale delegated case", async () => {
  await delegate();
  t.script.push({ text: "Det är en annan artikel." });
  await results((await owner.send(rille, "Jag menar den andra.")).runId!);
  calls.length = 0;
  const { runId } = await owner.send(rille, "har du tagit bort facebookinlägget");
  expect(await results(runId!)).toEqual([]);
  expect(calls).toEqual([]);
  const { body } = await owner.get<MessagesResponse>(`/bots/${rille}/messages`);
  expect(body.messages.find(m => m.runId === runId && m.senderType === "bot")?.text).toContain("vilket Facebookinlägg");
});

it("checks an explicit id again on a repeat question and reports the new state", async () => {
  const first = await owner.send(rille, "Är Facebookinlägget borta? Relay-id " + postId);
  await results(first.runId!);
  removed = true;
  const second = await owner.send(rille, "Är Facebookinlägget borta nu?");
  await results(second.runId!);
  expect(calls).toEqual([before, before]);
  expect(t.script.requests).toHaveLength(0);
  const { body } = await owner.get<MessagesResponse>(`/bots/${rille}/messages`);
  const response = (id: string) => body.messages.find(m => m.runId === id && m.senderType === "bot")?.text;
  expect(response(first.runId!)).toContain("fortfarande publicerat");
  expect(response(second.runId!)).toContain("avpublicerat");
});

it("preserves an assignment when the owner asks a status question before the first turn", async () => {
  const engine = t.hub.ctx.engine;
  const launch = vi.spyOn(engine as unknown as { launch(id: string, bot: string): void }, "launch")
    .mockImplementationOnce(() => {});
  t.script.push({ text: "Granskningen är färdig." });
  try {
    const task = await owner.send(rille, "Granska uppgifterna om https://annannytt.se/nyhet/huset-123");
    const side = await owner.send(rille, "har du tagit bort facebookinlägget");
    expect(side).toMatchObject({ runId: task.runId, steered: true });
    expect(t.script.requests).toHaveLength(0);
    engine.resume(task.runId!, rille);
    await results(task.runId!);
    expect(calls.map(c => c.name)).toEqual(["list_posts"]);
    expect(t.script.requests).toHaveLength(1);
    const { body } = await owner.get<MessagesResponse>(`/bots/${rille}/messages`);
    const answers = body.messages.filter(m => m.runId === task.runId && m.senderType === "bot" && m.kind === "chat");
    expect(answers.map(m => m.text)).toEqual([expect.stringContaining("annannytt.se, artikel 123"), "Granskningen är färdig."]);
  } finally { launch.mockRestore(); }
});

it("keeps the original tool work alive when a read-only status question arrives during the run", async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const original = t.script.streamTurn.bind(t.script);
  let first = true;
  t.script.push(toolCall("get_current_time", {}), { text: "Granskningen är färdig." });
  t.script.streamTurn = async req => {
    if (first) { first = false; entered(); await gate; }
    return original(req);
  };
  try {
    const task = await owner.send(rille, "Granska uppgifterna om https://annannytt.se/nyhet/huset-123");
    await started;
    const side = await owner.send(rille, "har du tagit bort facebookinlägget");
    expect(side).toMatchObject({ runId: task.runId, steered: true });
    release();
    await results(task.runId!);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: "list_posts", args: { accountId: "annannytt" } });
    expect(t.script.requests).toHaveLength(2);
    const { body } = await owner.get<MessagesResponse>(`/bots/${rille}/messages`);
    const answers = body.messages.filter(m => m.runId === task.runId && m.senderType === "bot" && m.kind === "chat");
    expect(answers.map(m => m.text)).toEqual(expect.arrayContaining([
      expect.stringContaining("annannytt.se, artikel 123"), "Granskningen är färdig.",
    ]));
  } finally { release(); t.script.streamTurn = original; }
});

it("does not choose between two articles in the same report", async () => {
  t.script.push({ text: "Två rapporter om " + article + " och https://annannytt.se/nyhet/huset-123." });
  await results((await owner.send(ralle, "Vilka rapporter?")).runId!);
  const question = await owner.send(ralle, "Ligger Facebookinlägget kvar?");
  expect(await results(question.runId!)).toHaveLength(0);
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
