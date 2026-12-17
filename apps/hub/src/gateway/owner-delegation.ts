import { and, eq, gt, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "../db/client.js";
import { bots, exchanges, messages, runs, threadParticipants, threads, toolCalls, users } from "../db/schema.js";
import type { Invocation } from "./gateway.js";

const parent = alias(runs, "delegating_run");
const source = alias(bots, "delegating_bot");
const dm = alias(threads, "delegating_dm");
const order = alias(messages, "owner_order");
const newer = alias(messages, "changed_order");
const owner = alias(threadParticipants, "dm_owner");
const sender = alias(threadParticipants, "dm_sender");
const peer = alias(threadParticipants, "exchange_peer");

// A question may narrow a private order but can never supply one. Keep context, quotes,
// advice and conditional requests out of the action check. The caller verifies the exact target.
function action(text: string, delegated = false) {
  let line = text.normalize("NFC").toLocaleLowerCase("sv").replace(/ +/g, " ").replace(/^ | $/g, "");
  if (delegated) {
    // The question may include an urgency label and a quoted headline. Neither
    // the headline nor material pasted under the context heading is an order.
    line = line.split(/\r?\n\r?\nunderlag:\r?\n/, 1)[0]!
      .replace(/^brådskande: /, "")
      .replace(/(artikeln|inlägget) (?:"[^"\r\n]+"|”[^”\r\n]+”)/gu, "$1");
    // Evaluate the requested action separately from subsequent reporting and
    // background ("objektet är inte sålt"). Never ignore a cancellation.
    const [request, ...rest] = line.split(/(?<=[.!])\s+/);
    if (rest.some(part => /\b(?:nej|stopp|avvakta|avbryt|avstå|vänta|låt bli|gör inget|gör inte|ta inte|inte än|ångra|endast om|bara om|om|ifall)\b/u.test(part))) return null;
    line = request!;
  }
  if (!line || /[\p{Cc}\p{Cf}“”«»">]/u.test(line) || (line.includes("?") && !/^kan du [^?]+\?$/.test(line))) return null;
  if (/(?<!\p{L})(?:inte|ej|nej|inget|ingen|aldrig|vänta|stopp|avvakta|avbryt|kanske|eventuellt|om|ifall|innan|senare|först|förslag|råd|istället|eller|utan att|låt bli)(?!\p{L})/u.test(line)) return null;
  const task = line.replace(/^(?:kan du (?:snälla )?|snälla |jag vill att du )/, "");
  if (/^(?:avpublicera|ta (?:bort|ner|ned)|plocka (?:bort|ner|ned)) /.test(task)) return "unpublish";
  if (/^(?:uppdatera|ändra|byta?|rätta|korrigera) /.test(task)) return "edit";
  return null;
}

export function sameRequestedWork(text: string, task: string): boolean {
  const requested = action(text);
  return requested !== null && requested === action(task, true);
}

/**
 * Evidence of a single, live delegation, never blanket editorial authority. An ask's parent
 * must still be parked on this exact call. A handoff's parent may already have finished.
 * Only the original owner's words leave this function, never the question or its context.
 */
export async function ownerDelegation(db: DbOrTx, inv: Invocation, matches = sameRequestedWork): Promise<{ text: string; runId: string } | null> {
  const { exchange: ex, botId, ownerId, threadId, runId } = inv;
  if (!ex || (ex.kind !== "ask" && ex.kind !== "handoff") || ex.crossOwner || ex.askerOwnerId !== ownerId ||
      ex.askerBotId === botId || ex.chain.length !== 1 || ex.chain[0] !== ex.askerBotId ||
      inv.untrustedMail || inv.slack || inv.scan || inv.reflection || inv.researchPart || inv.newsScoped ||
      inv.humanSourceMessageId || inv.preApproved || inv.signal.aborted) return null;
  const ask = ex.kind === "ask";
  const [link] = await db.select({
    runId: parent.id, text: order.text, question: exchanges.question, remaining: exchanges.remaining,
    chain: exchanges.chain, files: exchanges.files,
  }).from(exchanges)
    .innerJoin(users, and(eq(users.id, ownerId), isNull(users.deactivatedAt)))
    .innerJoin(bots, and(eq(bots.id, botId), eq(bots.ownerId, ownerId), eq(bots.autonomy, "free"), eq(bots.archived, false), eq(bots.paused, false)))
    .innerJoin(source, and(eq(source.id, ex.askerBotId), eq(source.ownerId, ownerId), eq(source.archived, false), eq(source.paused, false)))
    .innerJoin(runs, and(eq(runs.id, runId), eq(runs.botId, botId), eq(runs.exchangeId, exchanges.id), eq(runs.threadId, threadId),
      eq(runs.trigger, ask ? "exchange" : "handoff"), eq(runs.status, "running"), isNull(runs.groupId), isNull(runs.slackThreadId)))
    .innerJoin(threads, and(eq(threads.id, threadId), eq(threads.type, ask ? "bot_to_bot" : "private")))
    .innerJoin(threadParticipants, and(eq(threadParticipants.threadId, threadId), eq(threadParticipants.botId, botId)))
    .innerJoin(peer, and(eq(peer.threadId, threadId), ask ? eq(peer.botId, ex.askerBotId) : eq(peer.userId, ownerId)))
    .innerJoin(messages, and(eq(messages.id, runs.triggerMessageId), eq(messages.runId, runId), eq(messages.threadId, threadId),
      eq(messages.senderType, "bot"), eq(messages.senderBotId, ex.askerBotId), isNull(messages.senderUserId), isNull(messages.slack),
      eq(messages.kind, ask ? "chat" : "handoff"), eq(messages.status, "complete"), eq(messages.superseded, false), eq(messages.steered, false),
      ask ? isNull(messages.exchangeId) : eq(messages.exchangeId, exchanges.id)))
    .innerJoin(parent, and(eq(parent.id, exchanges.askerRunId), eq(parent.botId, ex.askerBotId), eq(parent.trigger, "message"),
      isNull(parent.exchangeId), isNull(parent.groupId), isNull(parent.routineId), isNull(parent.slackThreadId),
      ask ? eq(parent.status, "waiting_approval") : inArray(parent.status, ["running", "completed"])))
    .innerJoin(toolCalls, and(eq(toolCalls.id, exchanges.askerToolCallId), eq(toolCalls.exchangeId, exchanges.id),
      eq(toolCalls.botId, ex.askerBotId), eq(toolCalls.runId, parent.id), isNull(toolCalls.connectorId),
      eq(toolCalls.tool, ask ? "ask_bot" : "hand_off"), eq(toolCalls.outcome, ask ? "running" : "ok")))
    .innerJoin(dm, and(eq(dm.id, parent.threadId), eq(dm.type, "private")))
    .innerJoin(owner, and(eq(owner.threadId, dm.id), eq(owner.userId, ownerId)))
    .innerJoin(sender, and(eq(sender.threadId, dm.id), eq(sender.botId, ex.askerBotId)))
    .innerJoin(order, and(eq(order.id, parent.triggerMessageId), eq(order.runId, parent.id), eq(order.threadId, dm.id),
      eq(order.senderType, "user"), eq(order.senderUserId, ownerId), isNull(order.senderBotId), isNull(order.slack),
      eq(order.kind, "chat"), eq(order.status, "complete"), eq(order.steered, false), eq(order.superseded, false)))
    .where(and(
      eq(exchanges.id, ex.exchangeId), eq(exchanges.kind, ex.kind), eq(exchanges.status, ask ? "running" : "accepted"),
      eq(exchanges.threadId, threadId), eq(exchanges.targetRunId, runId), eq(exchanges.targetBotId, botId),
      eq(exchanges.askerBotId, ex.askerBotId), eq(exchanges.askerOwnerId, ownerId), eq(exchanges.targetOwnerId, ownerId),
      eq(exchanges.depth, 1), eq(exchanges.crossOwner, false), isNull(exchanges.finishedAt), gt(exchanges.expiresAt, new Date()),
      ask ? sql`${parent.state}->'pending'->>'exchangeId' = ${exchanges.id}::text
        and ${parent.state}->'pending'->>'toolCallRowId' = ${toolCalls.id}::text` : undefined,
      sql`${parent.untrustedMail} is not true and ${runs.untrustedMail} is not true
        and ${parent.state}->>'untrustedMail' is distinct from 'true'
        and ${parent.state}->>'mailSource' is distinct from 'true'`,
      // A newer instruction, including steering still waiting to be injected, invalidates the grant.
      notExists(db.select({ id: newer.id }).from(newer).where(and(eq(newer.senderType, "user"), ne(newer.id, order.id),
        or(eq(newer.runId, parent.id), eq(newer.runId, runId), and(eq(newer.threadId, dm.id), gt(newer.createdAt, order.createdAt)))))),
    ));
  if (!link || link.chain.length !== 1 || link.chain[0] !== ex.askerBotId || link.files.length ||
      !matches(link.text, link.remaining || link.question)) return null;
  return { text: link.text, runId: link.runId };
}
