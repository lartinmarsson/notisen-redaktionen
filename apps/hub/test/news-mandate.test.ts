import { randomUUID as id } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { expect, it } from "vitest";
import { newsFailure } from "../src/automation/news-outcome.js";
import * as schema from "../src/db/schema.js";
import { editorialReceipt } from "../src/gateway/editorial.js";
import type { Invocation } from "../src/gateway/gateway.js";
import { grantNewsMandate, newsDecision } from "../src/gateway/news-mandate.js";
import { followupReasons } from "../src/gateway/news-reasons.js";
import { webFetchTool } from "../src/gateway/tools/web-fetch.js";
import type { RegisteredTool, ToolContext } from "../src/gateway/types.js";
import { WebReads } from "../src/gateway/web-reads.js";
import { sha256 } from "../src/lib/crypto.js";
import { TEST_DATABASE_URL } from "./support/env.js";

const { bots, users, threads, threadParticipants, connectors, connectorTools, routineRuns, routines, runs,
  exchanges, messages, toolCalls } = schema;
const url = "https://notisen.se/sverige/ett-uppslag";
const evidence = "https://polisen.se/nyheter/test(1)?ort=Stockholm&ar=2026";
const handoffText = "Granska uppslag. [Polisen](" + evidence + "#nyhet).";
const task = "Bevaka svenska nyheter och lämna verifierade tips till redaktören.";
const ownerId = id(), sourceBotId = id(), targetBotId = id(), routineId = id(), rr = id(), source = id(), target = id();
const riksConnectorId = id(), leifConnectorId = id(), exchangeId = id(), message = id();
const grant = { ownerId, sourceBotId, targetBotId, routineId, leifConnectorId, riksConnectorId,
  taskHash: sha256(task), category: "sverige" as const, allowFollowups: true };

it("receipts cover readable news pages, not contacts, empty pages or a redirect's original address", async () => {
  const read = async (url: string, text: string, args = {}, newsDiscovery = true) => {
    const webReads = new WebReads();
    webReads.pages.get = async () => ({ url, text, title: null, description: null, contact: null, menuLinks: null, truncated: false });
    const out = await webFetchTool.execute({ url: evidence, ...args }, { webReads, newsDiscovery, ownerId } as ToolContext);
    return typeof out === "string" ? undefined : out.articleReceipt;
  };
  expect(await read(evidence + "#nyhet", "Besked")).toEqual({
    ownerId, site: "web", action: "inspect", article: sha256(evidence),
  });
  expect((await read(url, "Besked"))?.article).toBe(sha256(url));
  expect(await read(evidence, "   ")).toBeUndefined();
  expect(await read(evidence, "Kontakt", { fraga: "Hämta kontaktuppgifter" })).toBeUndefined();
  expect(await read(evidence, "Bolag", { orgnr: "5561234567" })).toBeUndefined();
  expect(await read(evidence, "Besked", {}, false)).toBeUndefined();
});

it("binds a quiet mandate to a private owner, schedule, reviewed tools, a single handoff and a proven target", async () => {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  const rollback = new Error("rollback fixtures");
  try {
    await drizzle(client, { schema }).transaction(async db => {
      await db.insert(users).values({ id: ownerId, name: "Test", email: ownerId + "@example.test" });
      for (const [botId, threadId] of [[sourceBotId, source], [targetBotId, target]] as const) {
        await db.insert(bots).values({ id: botId, ownerId, name: botId === sourceBotId ? "Bevakare" : "Redaktör - Rikstäckande",
          label: botId === targetBotId ? "Notisen Riksnyheter" : null,
          autonomy: "free", avatar: { kind: "initial", initial: "T", color: "#003344" } });
        await db.insert(threads).values({ id: threadId, type: "private" });
        await db.insert(threadParticipants).values([{ threadId, userId: ownerId }, { threadId, botId }]);
      }
      const tools: Record<string, RegisteredTool> = {};
      for (const [connectorId, endpoint, names] of [
        [leifConnectorId, "https://leif.srv1589190.hstgr.cloud/mcp", ["search"]],
        [riksConnectorId, "https://notisen.se/api/mcp", ["create_article", "publish_article", "get_article", "update_article"]],
      ] as const) {
        const slug = "test" + connectorId.slice(0, 8);
        await db.insert(connectors).values({ id: connectorId, name: slug, slug, authMode: "oauth", kind: "remote",
          iconColor: "#123456", iconInitial: "S", url: endpoint });
        for (const name of names) {
          const contentHash = sha256(name), modelName = slug + "__" + name;
          const editorial = ({ search: "leif.search", create_article: "riks.draft", get_article: "riks.inspect",
            update_article: "riks.update", publish_article: "riks.publish" } as const)[name];
          await db.insert(connectorTools).values({ connectorId, name, modelName, contentHash, description: name,
            inputSchema: {}, suggestedClass: "write", suggestedCategories: ["send_external"], toolClass: "write", categories: ["send_external"],
            reviewed: true, reviewedHash: contentHash });
          tools[name] = { name: modelName, toolClass: "write", categories: ["send_external"], reviewed: true,
            connector: { id: connectorId, name: slug, reviewedHash: contentHash, editorial } } as RegisteredTool;
        }
      }
      await db.insert(routines).values({ id: routineId, ownerId, botId: sourceBotId, name: task, task,
        schedule: { kind: "interval", minutes: 30 }, anchorAt: new Date(), delivery: "decision", proposedByBot: true });
      const binding = await grantNewsMandate(db, grant);
      const now = new Date(binding.since + 100);
      const [parent] = await db.insert(runs).values({ botId: sourceBotId, threadId: source, trigger: "routine",
        routineId, routineRunId: rr, status: "running", startedAt: now, createdAt: now }).returning();
      await db.insert(routineRuns).values({ id: rr, routineId, botId: sourceBotId, backgroundThreadId: source,
        trigger: "schedule", status: "running", runId: parent!.id, createdAt: now, startedAt: now, scheduledFor: now });
      const watch: Invocation = { botId: sourceBotId, ownerId, threadId: source, runId: parent!.id,
        memoryBlocked: true, tainted: true, approvedOnceTools: [], humanSourceMessageId: null,
        call: { id: id(), name: "test", arguments: "{}" }, signal: new AbortController().signal };
      const search = tools.search!, create = tools.create_article!, publish = tools.publish_article!, edit = tools.update_article!;
      const pass = async (inv: Invocation, tool: RegisteredTool, args: Record<string, unknown>) =>
        (await newsDecision(db, inv, tool, args))?.allow === true;
      const handoff = { startsHandoff: true } as RegisteredTool;
      expect(await pass(watch, search, { q: "nytt" })).toBe(true);
      expect(await newsDecision(db, { ...watch, humanSourceMessageId: id() }, search, { q: "nytt" }))
        .toMatchObject({ allow: false, reason: expect.stringContaining("chattfråga") });
      expect(await pass(watch, search, { q: "nytt", to: "other" })).toBe(false);
      expect(await pass({ ...watch, untrustedMail: true }, search, { q: "nytt" })).toBe(false);
      expect(await pass(watch, { ...search, connector: { ...search.connector!, reviewedHash: "changed" } }, { q: "nytt" })).toBe(false);
      expect(await pass(watch, handoff, { recipient: "Annan bot" })).toBe(false);
      expect(await pass(watch, handoff, { recipient: "Redaktör" })).toBe(true);
      expect(await pass(watch, handoff, { recipient: "Redaktör - Rikstäckande (Notisen Riksnyheter)" })).toBe(true);
      expect(await pass(watch, handoff, { recipient: "Redaktör (Annan etikett)" })).toBe(false);
      await db.update(routineRuns).set({ trigger: "slack" }).where(eq(routineRuns.id, rr));
      expect(await pass(watch, search, { q: "nytt" })).toBe(false);
      await db.update(routineRuns).set({ trigger: "schedule", status: "completed" }).where(eq(routineRuns.id, rr));
      await db.update(runs).set({ status: "completed" }).where(eq(runs.id, parent!.id));
      const [child] = await db.insert(runs).values({ botId: targetBotId, threadId: target, trigger: "handoff",
        exchangeId, status: "running", startedAt: now }).returning();
      await db.insert(exchanges).values({ id: exchangeId, kind: "handoff", askerBotId: sourceBotId, askerOwnerId: ownerId,
        askerRunId: parent!.id, targetBotId, targetOwnerId: ownerId, targetRunId: child!.id, threadId: target,
        question: handoffText, chain: [sourceBotId], depth: 1, crossOwner: false, status: "accepted", expiresAt: now });
      await db.insert(messages).values({ id: message, threadId: target, senderType: "bot", senderBotId: sourceBotId,
        runId: child!.id, exchangeId, kind: "handoff", text: handoffText });
      await db.update(runs).set({ triggerMessageId: message }).where(eq(runs.id, child!.id));
      const editor: Invocation = { ...watch, botId: targetBotId, threadId: target, runId: child!.id,
        exchange: { exchangeId, kind: "handoff", askerBotId: sourceBotId, askerOwnerId: ownerId, askerBotName: "Bevakare",
          askerOwnerName: "Test", chain: [sourceBotId], crossOwner: false } };
      const data = { status: "draft", title: "Test", author_slug: "test", category: "sverige",
        sources: [{ url: "https://www.scb.se/nyheter.pdf" }, { url: evidence }] };
      expect(await pass(editor, create, data)).toBe(true);
      for (const bad of ["https://?", "https://localhost/", "https://user:pass@www.scb.se/",
        "http://127.0.0.1/", "http://[::1]/", "https://i.local/", "https://bad-.se/", "file:///test"]) {
        expect(await pass(editor, create, { ...data, sources: [...data.sources, { url: bad }] })).toBe(false);
      }
      expect(await pass(editor, create, { ...data, sources: [{ url: evidence + "1" }] })).toBe(false);
      expect(await pass(editor, create, { ...data, sources: [{ url: evidence + "#avsnitt" }] })).toBe(true);
      expect(await pass(editor, create, { ...data, status: "published" })).toBe(false);
      expect(await pass(editor, create, { ...data, category: "varlden" })).toBe(false);
      expect(await pass({ ...editor, exchange: { ...editor.exchange!, crossOwner: true } }, create, data)).toBe(false);
      expect(await pass(editor, handoff, { recipient: sourceBotId })).toBe(false);
      // The watch can finish while the editor is still queued. A failed
      // discovery lookup alone must not poison an independently sourced tip.
      const lookup = id(), fetchId = id(), transfer = id();
      const before = new Date(Date.now() - 10_000);
      const attempt = { botId: sourceBotId, runId: parent!.id, categories: [], arguments: {},
        toolClass: "read" as const, createdAt: before, finishedAt: before };
      const sourceRef = { site: "web", action: "inspect", ownerId, article: sha256(evidence) } as const;
      await db.insert(toolCalls).values([
        { ...attempt, id: lookup, modelCallId: id(), connectorId: leifConnectorId, tool: search.name,
          outcome: "error", errorCode: "connector_unreachable", error: "Bad Gateway" },
        { ...attempt, id: fetchId, modelCallId: id(), tool: "web_fetch", arguments: { url: evidence }, editorial: sourceRef, outcome: "ok" },
        { ...attempt, id: transfer, modelCallId: id(), tool: "hand_off", outcome: "ok", exchangeId },
      ]);
      const checkSource = () => newsFailure(db, parent!);
      const link = eq(exchanges.id, exchangeId);
      const read = eq(toolCalls.id, fetchId);
      expect(await checkSource()).toMatchObject({ error: expect.stringContaining("Sökning i Leif") });
      await db.update(exchanges).set({ askerToolCallId: transfer, status: "running" }).where(link);
      expect(await checkSource()).toBeNull();
      await db.update(exchanges).set({ status: "accepted" }).where(link);
      expect(await checkSource()).toBeNull();
      expect(await pass(editor, create, data)).toBe(true);
      for (const change of [{ arguments: { url: evidence + "2" } }, { outcome: "error" as const },
        { arguments: { url: evidence, fraga: "kontakt" } }, { arguments: { url: evidence, orgnr: "5561234567" } },
        { editorial: null }, { editorial: { ...sourceRef, article: sha256(url) } }, { editorial: { ...sourceRef, ownerId: id() } },
        { finishedAt: new Date(Date.now() + 60_000) }, { runId: child!.id, botId: targetBotId }]) {
        await db.update(toolCalls).set(change).where(read);
        expect(await checkSource()).toMatchObject({ error: expect.stringContaining("Sökning i Leif") });
        await db.update(toolCalls).set({ ...attempt, arguments: { url: evidence }, editorial: sourceRef, outcome: "ok" }).where(read);
      }
      await db.update(toolCalls).set({ outcome: "refused" }).where(eq(toolCalls.id, lookup));
      expect(await checkSource()).toMatchObject({ error: expect.stringContaining("Sökning i Leif") });
      await db.update(exchanges).set({ askerToolCallId: null }).where(link);
      await db.delete(toolCalls).where(eq(toolCalls.runId, parent!.id));
      const article = id();
      expect(await pass(editor, publish, { id: article })).toBe(false);
      expect(await pass(editor, edit, { id: article, title: "Fel" })).toBe(false);
      const action = { botId: targetBotId, runId: child!.id, connectorId: riksConnectorId, categories: [],
        arguments: {}, toolClass: "write" as const, outcome: "ok" as const };
      // A previously published article must be proven by this owner's
      // publication and matching, fresh reads on both sides of the handoff.
      const old = id();
      const [previous] = await db.insert(runs).values({ botId: targetBotId, threadId: target,
        trigger: "message", status: "completed" }).returning();
      const priorAt = new Date(binding.since - 60000);
      await db.insert(toolCalls).values({ ...action, runId: previous!.id, modelCallId: id(), tool: publish.name,
        createdAt: priorAt, editorial: { article: old, ownerId, site: "riks", action: "publish" } });
      await db.update(exchanges).set({ question: "Följ upp " + url, remaining: "Källa (" + evidence + ")." }).where(eq(exchanges.id, exchangeId));
      const inspect = { ...action, tool: tools.get_article!.name, toolClass: "read" as const,
        editorial: editorialReceipt("riks.inspect", { id: old }, JSON.stringify({
          article: { id: old, status: "published", visible_to_readers: true, category: "sverige", url },
        }), ownerId) };
      await db.insert(toolCalls).values({ ...inspect, modelCallId: id() });
      expect(await pass(editor, edit, { id: old, title: "Nytt" })).toBe(false);
      await db.insert(toolCalls).values({
        ...inspect, modelCallId: id(), runId: parent!.id, botId: sourceBotId, createdAt: priorAt,
      });
      expect(await pass(editor, edit, { id: old, title: "Nytt" })).toBe(true);
      expect(await pass(editor, edit, { id: old, sources: [{ url }] })).toBe(false);
      expect(await pass(editor, edit, { id: old, sources: data.sources })).toBe(true);
      expect(await pass(editor, publish, { id: old })).toBe(false);
      expect(await newsDecision(db, editor, edit, { id: old, title: "Nytt", status: "draft" }))
        .toEqual({ allow: false, reason: followupReasons.fields });

      // Another article, originally published in one create_article call. The
      // handoff and CMS use equivalent public links. Each bot reads it afresh.
      const liveId = id(), beforeId = id(), afterId = id(), createId = id();
      const page = "https://notisen.se/sverige/direkt";
      const alias = "https://www.notisen.se/sverige/direkt/";
      const published = new Date(+priorAt - 1000);
      const args = { status: "published", category: "sverige", event_id: id(), author_slug: "test" };
      const live = { ...args, id: liveId, url: page, visible_to_readers: true, published_at: published.toISOString() };
      const readLive = (query: Record<string, unknown>, changes = {}) =>
        editorialReceipt("riks.inspect", query, JSON.stringify({ article: { ...live, ...changes } }), ownerId);
      const follow = () => newsDecision(db, editor, edit, { id: liveId, title: "Fortsättning" });
      const noPrior = { allow: false, reason: followupReasons.prior };
      await db.update(exchanges).set({ question: "Följ upp " + alias }).where(eq(exchanges.id, exchangeId));
      await db.insert(toolCalls).values([
        { ...inspect, id: beforeId, modelCallId: id(), runId: parent!.id, botId: sourceBotId,
          createdAt: priorAt, arguments: { url: alias }, editorial: readLive({ url: alias }) },
        { ...inspect, id: afterId, modelCallId: id(), arguments: { id: liveId }, editorial: readLive({ id: liveId }) },
      ]);
      expect(await follow()).toEqual(noPrior);
      const direct = editorialReceipt("riks.draft", args, JSON.stringify({ article: live }), ownerId);
      expect(direct).toMatchObject({ action: "publish", site: "riks", article: liveId, ownerId });
      const legacy = { ...action, runId: previous!.id, tool: create.name, arguments: args,
        createdAt: new Date(+published - 1000), finishedAt: priorAt, editorial: null };
      await db.insert(toolCalls).values({ ...legacy, id: createId, modelCallId: id(), editorial: direct });
      expect(await follow()).toEqual({ allow: true });

      // Legacy rows lack the receipt. Only a single matching successful
      // publication spanning the exact CMS timestamp may stand in for it.
      const previousCall = (patch: Partial<typeof toolCalls.$inferInsert> = {}) =>
        db.update(toolCalls).set({ ...legacy, ...patch }).where(eq(toolCalls.id, createId));
      await previousCall();
      expect(await follow()).toEqual({ allow: true });
      for (const patch of [
        { outcome: "error" }, { outcome: "refused" }, { tool: edit.name },
        { botId: sourceBotId, runId: parent!.id },
        { createdAt: new Date(+published + 1) }, { finishedAt: new Date(+published - 1) },
        { arguments: { ...args, event_id: id() } }, { arguments: { ...args, author_slug: "annan" } },
        { arguments: { ...args, category: "blaljus" } }, { arguments: { ...args, status: "draft" } },
        { arguments: { ...args, published_at: live.published_at } },
      ] satisfies Partial<typeof toolCalls.$inferInsert>[]) {
        await previousCall(patch);
        expect(await follow(), JSON.stringify(patch)).toEqual(noPrior);
      }
      await previousCall();
      for (const changes of [{ event_id: id() }, { author_slug: "annan" },
        { published_at: new Date(+published + 1).toISOString() }, { published_at: null }]) {
        await db.update(toolCalls).set({ editorial: readLive({ id: liveId }, changes) }).where(eq(toolCalls.id, afterId));
        expect(await follow(), JSON.stringify(changes)).toEqual(noPrior);
      }
      await db.update(toolCalls).set({ editorial: readLive({ id: liveId }, { category: "blaljus" }) })
        .where(eq(toolCalls.id, afterId));
      expect(await follow()).toEqual({ allow: false, reason: followupReasons.mismatch });
      await db.update(toolCalls).set({ editorial: readLive({ id: liveId }), outcome: "error" }).where(eq(toolCalls.id, afterId));
      expect(await follow()).toEqual({ allow: false, reason: followupReasons.editor });
      await db.update(toolCalls).set({ outcome: "ok" }).where(eq(toolCalls.id, afterId));
      await db.update(toolCalls).set({ botId: targetBotId }).where(eq(toolCalls.id, beforeId));
      expect(await follow()).toEqual({ allow: false, reason: followupReasons.source });
      await db.update(toolCalls).set({ botId: sourceBotId }).where(eq(toolCalls.id, beforeId));
      const duplicate = id();
      await db.insert(toolCalls).values({ ...legacy, id: duplicate, modelCallId: id(), outcome: "error" });
      expect(await follow()).toEqual({ allow: true });
      await db.update(toolCalls).set({ outcome: "ok" }).where(eq(toolCalls.id, duplicate));
      expect(await follow()).toEqual(noPrior);

      await db.update(exchanges).set({ question: "Följ upp ett annat uppslag" }).where(eq(exchanges.id, exchangeId));
      expect(await pass(editor, edit, { id: old, title: "Nytt" })).toBe(false);
      await db.insert(toolCalls).values({ ...action, modelCallId: id(), tool: create.name,
        editorial: editorialReceipt("riks.draft", data, JSON.stringify({ article: { id: article, status: "draft" } }), ownerId) });
      expect(await pass(editor, publish, { id: article })).toBe(true);
      expect(await pass(editor, publish, { id: id() })).toBe(false);
      expect(await pass(editor, edit, { id: article, title: "Nytt" })).toBe(true);
      expect(await pass(editor, edit, { id: article, sources: [{ url: "https://www.scb.se/" }] })).toBe(false);
      expect(await pass(editor, edit, { id: article, sources: data.sources })).toBe(true);
      expect(await pass(editor, edit, { id: article, status: "published" })).toBe(false);
      expect(await pass(editor, create, data)).toBe(false);
      const release = id();
      await db.insert(toolCalls).values({ ...action, id: release, modelCallId: id(), tool: publish.name,
        editorial: editorialReceipt("riks.publish", { id: article }, "{}", ownerId) });
      expect(await pass(editor, edit, { id: article, title: "Rättad rubrik" })).toBe(true);
      expect(await pass(editor, edit, { id: article, sources: data.sources })).toBe(true);
      expect(await pass(editor, edit, { id: article, sources: [{ url: "https://www.scb.se/" }] })).toBe(false);
      expect(await pass(editor, edit, { id: article, status: "published" })).toBe(false);
      expect(await pass(editor, edit, { id: article })).toBe(false);
      expect(await pass(editor, edit, { title: "Saknar id" })).toBe(false);
      expect(await pass(editor, edit, { id: old, title: "Fel artikel" })).toBe(false);
      expect(await pass(editor, publish, { id: article })).toBe(false);
      expect(await pass(editor, create, data)).toBe(false);
      await db.update(routines).set({ newsMandate: { ...binding, allowFollowups: false } }).where(eq(routines.id, routineId));
      expect(await pass(editor, edit, { id: article, title: "Ej tillåtet" })).toBe(false);
      await db.update(routines).set({ newsMandate: binding }).where(eq(routines.id, routineId));
      await db.delete(toolCalls).where(eq(toolCalls.id, release));
      await db.update(routines).set({ task: "Ändrad uppgift" }).where(eq(routines.id, routineId));
      expect(await pass(editor, publish, { id: article })).toBe(false);
      await db.insert(toolCalls).values({ ...action, modelCallId: id(), tool: publish.name,
        outcome: "refused", error: "Nyhetsmandatet är inaktuellt." });
      const refused = await newsFailure(db, child!);
      expect(refused?.error).toContain("Publicering");
      expect(refused?.alert).toBeNull();
      const [history] = await db.select().from(routineRuns).where(eq(routineRuns.id, rr));
      expect(history?.status).toBe("failed");
      expect(history?.error).toContain("inaktuellt");
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally { await client.end(); }
});

it("retains a server article reference only for the exact published article id and canonical link", () => {
  const article = { id: id(), url, status: "published", category: "sverige" };
  const read = (identity: string, value: typeof article & { visible_to_readers?: unknown }) =>
    editorialReceipt("riks.inspect", { id: identity }, JSON.stringify({ article: value }), ownerId);
  const live = { ...article, visible_to_readers: true };
  expect(read(article.id, live)?.linkHash).toBe(sha256(url));
  const byUrl = (query: Record<string, unknown>) =>
    editorialReceipt("riks.inspect", query, JSON.stringify({ article: live }), ownerId);
  expect(byUrl({ url: url.replace("://", "://www.") + "/" })).toEqual(read(article.id, live));
  expect(byUrl({ id: article.id, url })).toEqual(read(article.id, live));
  for (const query of [{}, { id: id(), url }, { id: article.id, url: url + "-annan" },
    { url: url + "?preview=1" }, { url: url.replace("notisen.se", "other.test") }])
    expect(byUrl(query)).toBeUndefined();
  for (const visible_to_readers of [undefined, null, false, "true", 1, {}])
    expect(read(article.id, { ...article, visible_to_readers })).toBeUndefined();
  expect(read(id(), live)).toBeUndefined();
  expect(read(article.id, { ...live, url: url.replace("notisen.se", "other.test") })).toBeUndefined();
  expect(read(article.id, { ...live, status: "draft" })).toBeUndefined();
});

it("requires confirmation from both the direct publication request and the Riks response", () => {
  const live = { id: id(), status: "published", visible_to_readers: true };
  const receipt = (status: string, changes = {}) =>
    editorialReceipt("riks.draft", { status }, JSON.stringify({ article: { ...live, ...changes } }), ownerId);
  expect(receipt("published")).toEqual({ ownerId, site: "riks", action: "publish", article: live.id });
  expect(receipt("draft")).toBeUndefined();
  for (const changes of [{ visible_to_readers: false }, { visible_to_readers: "true" }, { status: "draft" },
    { published: false }, { id: null }]) expect(receipt("published", changes)).toBeUndefined();
});
