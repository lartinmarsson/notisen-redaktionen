import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lt, ne } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, connectors, connectorTools, exchanges, messages, runs, toolCalls } from "../db/schema.js";
import { editorialOrigin } from "./editorial-origin.js";
import type { Invocation } from "./gateway.js";
import { articleLinks, canonicalArticle, findRelayPosts } from "./relay-history.js";
import { relayPost, removalRequest, unpublishedArticle } from "./relay-removal.js";
import { relayQuestionTarget, relayStatusQuestion, type StatusSubject as Case } from "./relay-status-question.js";
import { wrapToolResult } from "./wrap.js";

type Base = Omit<Invocation, "call">;
const unknown = "Jag kan inte bekräfta Facebookstatus i Relay. Jag har inte gjort någon ändring.";
const unclear = "Jag kan inte bekräfta vilket Facebookinlägg frågan gäller. Skriv frågan med artikellänken eller Relay-id så kan jag kontrollera rätt inlägg. Jag har inte gjort någon ändring.";
const idFormat = /^[a-f0-9]{24}$/;

// A new message, including a routine notice or attachment, is a case boundary.
// Never go back through older conversations looking for the last known post id.
// This is read-only evidence, never authority to unpublish anything.
export async function statusCase(db: DbOrTx, base: Base, at: Date, replyId: string | null): Promise<Case | null> {
  const [last] = await db.select({
    id: messages.id, run: messages.runId, kind: messages.kind, from: messages.senderBotId,
    sender: messages.senderType, text: messages.text, user: messages.senderUserId,
    exchange: messages.exchangeId, files: messages.files, routine: messages.routineId,
  }).from(messages).where(and(eq(messages.threadId, base.threadId),
    lt(messages.createdAt, at), gt(messages.createdAt, new Date(at.getTime() - 24 * 60 * 60_000)),
    replyId ? eq(messages.id, replyId) : undefined,
    eq(messages.superseded, false), eq(messages.status, "complete"),
    inArray(messages.senderType, ["bot", "user"])))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(1);
  if (!last || last.files?.length || last.sender === "user" && last.user !== base.ownerId) return null;
  const incoming = last.kind === "bot_question" && last.exchange && last.from;
  if (!incoming && (last.kind !== "chat" || last.sender === "bot" && last.from !== base.botId)) return null;
  const links = articleLinks(last.text);
  if (!links || links.length > 1) return null;
  const mentioned = links[0] ? { article: links[0] } : null;
  if (!incoming && (last.routine || !last.run)) return mentioned;
  if (!incoming && last.run === base.runId) {
    const cms = await unpublishedArticle(db, last.run);
    if (cms && mentioned && canonicalArticle(cms.value) !== mentioned.article) return null;
    return cms ? { article: cms.value } : mentioned;
  }

  // If the previous turn was a real bot-to-bot task, join the two runs. A
  // refused tool call gives a candidate id only. Its article must match afresh.
  const [link, extra] = await db.select({
    parent: exchanges.askerRunId, child: exchanges.targetRunId, source: exchanges.askerBotId, target: exchanges.targetBotId,
  }).from(exchanges).where(and(
    incoming ? and(eq(exchanges.id, last.exchange!), eq(exchanges.targetBotId, base.botId),
      eq(exchanges.askerBotId, last.from!)) : and(eq(exchanges.askerRunId, last.run!), eq(exchanges.askerBotId, base.botId)),
    eq(exchanges.askerOwnerId, base.ownerId), eq(exchanges.targetOwnerId, base.ownerId),
    eq(exchanges.crossOwner, false), eq(exchanges.depth, 1),
    inArray(exchanges.status, ["answered", "completed"]))).limit(2);
  if (extra || (incoming && !link)) return null;
  const parent = link?.parent ?? last.run;
  if (!parent) return null;
  const [order] = await db.select({ text: messages.text }).from(runs)
    .innerJoin(bots, and(eq(bots.id, runs.botId), eq(bots.ownerId, base.ownerId), eq(bots.archived, false)))
    .innerJoin(messages, and(eq(messages.id, runs.triggerMessageId), eq(messages.runId, runs.id),
      eq(messages.senderUserId, base.ownerId), eq(messages.senderType, "user"), isNull(messages.slack)))
    .where(and(eq(runs.id, parent), eq(runs.trigger, "message"), eq(runs.status, "completed"),
      eq(runs.botId, link?.source ?? base.botId), isNull(runs.groupId),
      !incoming ? eq(runs.threadId, base.threadId) : undefined));
  if (!order) return incoming ? null : mentioned;
  // An immediate repeat of a read can reuse its target, never its old result.
  // For article lookups the answer already carries the canonical link above.
  if (!incoming && !link && relayStatusQuestion(order.text)) {
    if (mentioned) return mentioned;
    const [read, second] = await db.select({ args: toolCalls.arguments }).from(toolCalls)
      .innerJoin(connectors, eq(connectors.id, toolCalls.connectorId))
      .innerJoin(connectorTools, and(eq(connectorTools.connectorId, connectors.id),
        eq(connectorTools.modelName, toolCalls.tool)))
      .where(and(eq(toolCalls.runId, parent), eq(toolCalls.botId, base.botId),
        eq(connectors.url, "https://relay.notisen.se/mcp"), eq(connectorTools.name, "get_post"),
        eq(toolCalls.outcome, "ok"))).limit(2);
    const id = read?.args.postId;
    return !second && typeof id === "string" && idFormat.test(id) &&
      last.text.includes("med Relay-id " + id) ? { id } : null;
  }
  const cms = await unpublishedArticle(db, parent);
  const target = removalRequest(order.text);
  const evidence = cms?.value ?? (target?.type === "article" ? target.value : undefined);
  if (mentioned && evidence && canonicalArticle(evidence) !== mentioned.article) return null;
  const article = evidence ?? (!incoming ? mentioned?.article : undefined);
  const [post, more] = await db.select({ args: toolCalls.arguments }).from(toolCalls)
    .innerJoin(connectors, eq(connectors.id, toolCalls.connectorId))
    .innerJoin(connectorTools, and(eq(connectorTools.connectorId, connectors.id),
      eq(connectorTools.modelName, toolCalls.tool)))
    .where(and(eq(toolCalls.runId, link?.child ?? parent), eq(toolCalls.botId, link?.target ?? base.botId),
      eq(connectors.url, "https://relay.notisen.se/mcp"), eq(connectorTools.name, "unpublish_post"))).limit(2);
  if (more) return null;
  const id = post?.args.postId;
  if (typeof id === "string" && idFormat.test(id)) {
    if (article) return { id, article };
    if (target?.type === "post" && target.value === id) return { id };
  }
  return article ? { article } : null;
}

type Read = (operation: "get_post" | "list_posts", args: Record<string, unknown>) => Promise<unknown>;

export async function relayStatusAnswer(subject: Case, read: Read): Promise<string> {
  let id = subject.id;
  const suffix = subject.article ? " för [" + new URL(subject.article).hostname + ", artikel " +
    subject.article.split("-").at(-1) + "](" + subject.article + ")" : "";
  if (!id && subject.article) {
    const found = await findRelayPosts(subject.article, args => read("list_posts", args));
    if (!found.complete) return "Jag kan inte bekräfta Facebookstatus" + suffix +
      ". Kontrollen i Relay gav inget entydigt resultat. Jag har inte ändrat något.";
    if (!found.ids.length) return "Jag hittade ingen länk till artikeln bland de " + found.checked +
      " inlägg jag kontrollerade i Relay" + suffix + ". Det kan finnas inlägg utan länk eller utanför Relay. Jag har inte ändrat något.";
    id = found.ids[0];
  }
  if (!id || !idFormat.test(id)) return unclear;
  const post = await read("get_post", { postId: id });
  if (!post) return unknown;
  const state = relayPost(JSON.stringify(post), id, subject.article ?
    { type: "statusArticle", value: subject.article } : { type: "post", value: id });
  if (!state) return unknown;
  const name = "Facebookinlägget" + (suffix || " med Relay-id " + id);
  return state === "removed" ? "Enligt Relay är " + name + " avpublicerat. Jag har inte gjort någon ny borttagning."
    : "Enligt Relay är " + name + " fortfarande publicerat. Jag har inte gjort någon ändring.";
}

/** Only an authenticated question in the owner's private thread starts this check.
 * No generated command, delegation or external text can select a write tool. */
export async function answerRelayQuestion(app: AppContext, base: Base, checkLimits: () => Promise<void>): Promise<string> {
  if (!base.humanSourceMessageId || base.exchange || base.slack || base.newsScoped || base.scan || base.reflection ||
      await editorialOrigin(app.db, { ...base, call: { id: "", name: "", arguments: "{}" } }) !== "owner") return unclear;
  const [question] = await app.db.select().from(messages).where(and(
    eq(messages.id, base.humanSourceMessageId), eq(messages.runId, base.runId), eq(messages.threadId, base.threadId),
    eq(messages.senderUserId, base.ownerId), eq(messages.senderType, "user"), eq(messages.kind, "chat"),
    eq(messages.status, "complete"), eq(messages.superseded, false), isNull(messages.slack)));
  if (!question || question.files?.length) return unclear;
  const parsed = relayQuestionTarget(question.text);
  if (!parsed) return unclear;
  const subject = parsed.subject ?? await statusCase(app.db, base, question.createdAt, question.replyToId);
  if (!subject) return unclear;
  const tools = await app.db.select({ id: connectors.id, name: connectorTools.modelName, op: connectorTools.name })
    .from(connectors).innerJoin(connectorTools, eq(connectorTools.connectorId, connectors.id))
    .where(and(eq(connectors.url, "https://relay.notisen.se/mcp"), eq(connectors.kind, "remote"),
      eq(connectors.authMode, "user_secret"), eq(connectors.enabled, true), eq(connectorTools.available, true),
      inArray(connectorTools.name, ["list_posts", "get_post"])));
  const readers = tools.filter(t => t.op === "get_post");
  if (readers.length !== 1) return unknown;
  const signal = AbortSignal.any([base.signal, AbortSignal.timeout(45_000)]);
  let stopped: unknown;
  const read: Read = async (operation, args) => {
    const tool = tools.find(t => t.op === operation && t.id === readers[0]!.id);
    if (!tool || signal.aborted) return null;
    try { await checkLimits(); } catch (error) { stopped = error; return null; }
    const [later] = await app.db.select({ id: messages.id }).from(messages).where(and(
      eq(messages.threadId, base.threadId), eq(messages.senderType, "user"), ne(messages.id, question.id),
      gt(messages.createdAt, question.createdAt))).limit(1);
    if (later) return null;
    const out = await app.gateway.invoke({ ...base, signal, relayRead: { connectorId: tool.id, operation },
      foundTools: [tool.name], call: { name: tool.name, id: "status-" + randomUUID(), arguments: JSON.stringify(args) } });
    if (out.kind !== "result" || signal.aborted) return null;
    const json = out.content.split("\n").slice(2, -1).join("\n");
    if (out.content !== wrapToolResult(tool.name, json)) return null;
    try { return JSON.parse(json); } catch { return null; }
  };
  const answer = await relayStatusAnswer(subject, read).catch(error => {
    if (signal.aborted) return unknown;
    throw error;
  });
  if (stopped) throw stopped;
  base.signal.throwIfAborted();
  return answer;
}
