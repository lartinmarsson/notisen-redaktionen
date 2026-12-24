import type {
  AddressReason,
  FeedbackRating,
  Message,
  MessageFile,
  MessageKind,
  MessageSystemKind,
  MessagesQuery,
  MessagesResponse,
  MessageStatus,
  SenderType,
} from "@redaktionen/shared";
import { and, asc, desc, eq, inArray, ne, type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { approvals, bots, messageFeedback, messages, runs, toolCalls } from "../db/schema.js";
import { badRequest, notFound } from "../lib/errors.js";
import { publishBot } from "./bots.js";
import { type BotRow, type MessageRow, toApproval, toMessage, toRun, toToolCall } from "./serialize.js";

export const THUMBS_DOWN_FOLLOW_UP = "Tack för att du säger till. Vad blev fel? Berätta gärna, så gör jag bättre nästa gång.";

/** A message that starts like this asks the bot to stop, not to do something more. */
export const STOP_WORDS = /^\s*(stopp|stop|sluta|avbryt|stanna)(?![a-zåäö])/i;

export interface NewMessage {
  reportDecision?: MessageRow["reportDecision"];
  threadId: string;
  senderType: SenderType;
  senderUserId?: string | null;
  senderBotId?: string | null;
  text: string;
  replyToId?: string | null;
  runId?: string | null;
  status?: MessageStatus;
  steered?: boolean;
  important?: boolean;
  systemKind?: MessageSystemKind | null;
  kind?: MessageKind;
  exchangeId?: string | null;
  boardPostId?: string | null;
  routineId?: string | null;
  webhookId?: string | null;
  suggestionId?: string | null;
  briefId?: string | null;
  boardTriggerId?: string | null;
  connectorTriggerId?: string | null;
  connectorTriggerEventId?: string | null;
  addressedBotIds?: string[] | null;
  addressedReason?: AddressReason | null;
  /** V-07: attached files (paths in the bot owner's workspace). */
  files?: MessageFile[];
}

export async function insertMessageRow(db: DbOrTx, m: NewMessage): Promise<MessageRow> {
  const [row] = await db
    .insert(messages)
    .values({
      threadId: m.threadId,
      senderType: m.senderType,
      senderUserId: m.senderUserId ?? null,
      senderBotId: m.senderBotId ?? null,
      text: m.text,
      reportDecision: m.reportDecision ?? null,
      replyToId: m.replyToId ?? null,
      runId: m.runId ?? null,
      status: m.status ?? "complete",
      steered: m.steered ?? false,
      important: m.important ?? false,
      systemKind: m.systemKind ?? null,
      kind: m.kind ?? "chat",
      exchangeId: m.exchangeId ?? null,
      boardPostId: m.boardPostId ?? null,
      routineId: m.routineId ?? null,
      webhookId: m.webhookId ?? null,
      suggestionId: m.suggestionId ?? null,
      briefId: m.briefId ?? null,
      boardTriggerId: m.boardTriggerId ?? null,
      connectorTriggerId: m.connectorTriggerId ?? null,
      connectorTriggerEventId: m.connectorTriggerEventId ?? null,
      addressedBotIds: m.addressedBotIds ?? null,
      addressedReason: m.addressedReason ?? null,
      files: m.files ?? [],
    })
    .returning();
  return row!;
}

export function publishMessageCreated(ctx: AppContext, bot: Pick<BotRow, "id" | "ownerId">, row: MessageRow) {
  ctx.realtime.toUser(bot.ownerId, { type: "message.created", botId: bot.id, message: toMessage(row) });
  // A new bot or system message changes the owner's unread count.
  if (row.senderType !== "user" && row.kind !== "ack") {
    publishBot(ctx, bot.id).catch((err) => console.error("publishBot failed", err));
  }
}

export function publishMessageCompleted(ctx: AppContext, bot: Pick<BotRow, "id" | "ownerId">, row: MessageRow) {
  ctx.realtime.toUser(bot.ownerId, { type: "message.completed", botId: bot.id, message: toMessage(row) });
}

/** Posts a Swedish system message (budget, emergency stop, failures) in the bot's thread. */
export async function postSystemMessage(
  ctx: AppContext,
  bot: Pick<BotRow, "id" | "ownerId">,
  threadId: string,
  text: string,
  runId: string | null = null,
): Promise<MessageRow> {
  const row = await insertMessageRow(ctx.db, { threadId, senderType: "system", text, runId });
  publishMessageCreated(ctx, bot, row);
  return row;
}

async function feedbackFor(db: DbOrTx, userId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, { rating: FeedbackRating; comment: string | null }>();
  const rows = await db
    .select()
    .from(messageFeedback)
    .where(and(eq(messageFeedback.userId, userId), inArray(messageFeedback.messageId, ids)));
  return new Map(rows.map((r) => [r.messageId, { rating: r.rating, comment: r.comment }]));
}

export async function withFeedback(db: DbOrTx, userId: string, rows: MessageRow[]): Promise<Message[]> {
  const fb = await feedbackFor(
    db,
    userId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toMessage(r, fb.get(r.id) ?? null));
}

/**
 * Keyset condition on (created_at, id) relative to another message in the thread. The
 * cursor's timestamp is read inside SQL, never round-tripped through a JS Date: Postgres
 * keeps microseconds, a Date only milliseconds, and truncating it would skip rows.
 */
function relativeTo(op: "<" | ">", cursorId: string): SQL {
  return sql`(${messages.createdAt}, ${messages.id}) ${sql.raw(op)} (select m2.created_at, m2.id from messages m2 where m2.id = ${cursorId})`;
}

async function pageFrom(db: DbOrTx, threadId: string, direction: "older" | "newer", cursorId: string | null, limit: number): Promise<MessageRow[]> {
  const order = direction === "older" ? [desc(messages.createdAt), desc(messages.id)] : [asc(messages.createdAt), asc(messages.id)];
  return db
    .select()
    .from(messages)
    .where(and(eq(messages.threadId, threadId), cursorId ? relativeTo(direction === "older" ? "<" : ">", cursorId) : undefined))
    .orderBy(...order)
    .limit(limit);
}

async function hasAny(db: DbOrTx, threadId: string, op: "<" | ">", cursorId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.threadId, threadId), relativeTo(op, cursorId)))
    .limit(1);
  return !!row;
}

async function requireInThread(db: DbOrTx, threadId: string, id: string, what: string): Promise<void> {
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, id), eq(messages.threadId, threadId)));
  if (!row) throw badRequest(what);
}

/** The runs referenced by these messages, with their tool calls and approval cards. */
/**
 * The runs, tool calls and cards for a page. `byTrigger` (group threads): also the turns a
 * message on the page started (a message can start several turns, and a turn that only parks on
 * a card has no message of its own yet); the routing calls are not turns and are left out.
 */
/**
 * The runs, tool calls and approvals behind a page of messages. `viewerId` set (a group chat, where
 * other owners' bots run too): run_code's structured result is left out of calls by bots the viewer
 * does not own.
 */
export async function timelineFor(db: DbOrTx, rows: MessageRow[], byTrigger = false, viewerId: string | null = null, privateThreadId?: string) {
  const runIds = [...new Set(rows.map((r) => r.runId).filter((id): id is string => id !== null))];
  // A quiet check has no start card to anchor a genuine request for approval after reload.
  if (privateThreadId && !byTrigger) {
    const [waiting] = await db.select({ id: runs.id }).from(runs).where(and(eq(runs.threadId, privateThreadId),
      eq(runs.trigger, "routine"), eq(runs.status, "waiting_approval"), sql`${runs.triggerMessageId} is null`));
    if (waiting && !runIds.includes(waiting.id)) runIds.push(waiting.id);
  }
  if (byTrigger && rows.length) {
    const started = await db
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          inArray(
            runs.triggerMessageId,
            rows.map((r) => r.id),
          ),
          ne(runs.trigger, "group_routing"),
        ),
      );
    for (const r of started) if (!runIds.includes(r.id)) runIds.push(r.id);
  }
  if (runIds.length === 0) return { runs: [], toolCalls: [], approvals: [] };
  const [runRows, callRows, approvalRows] = await Promise.all([
    db.select().from(runs).where(inArray(runs.id, runIds)).orderBy(asc(runs.createdAt), asc(runs.id)),
    db.select().from(toolCalls).where(inArray(toolCalls.runId, runIds)).orderBy(asc(toolCalls.createdAt), asc(toolCalls.id)),
    db.select().from(approvals).where(inArray(approvals.runId, runIds)).orderBy(asc(approvals.createdAt), asc(approvals.id)),
  ]);
  let own: Set<string> | null = null;
  if (viewerId) {
    const botIds = [...new Set(callRows.map((c) => c.botId))];
    own = new Set(
      botIds.length
        ? (
            await db
              .select({ id: bots.id })
              .from(bots)
              .where(and(inArray(bots.id, botIds), eq(bots.ownerId, viewerId)))
          ).map((b) => b.id)
        : [],
    );
  }
  return {
    runs: runRows.map(toRun),
    toolCalls: callRows.map((c) => toToolCall(c, own === null || own.has(c.botId))),
    approvals: approvalRows.map(toApproval),
  };
}

/** GET /bots/:id/messages — see MessagesQuerySchema. Pages are always oldest first. */
export async function listMessages(db: DbOrTx, threadId: string, userId: string, opts: MessagesQuery, group = false): Promise<MessagesResponse> {
  const given = [opts.before, opts.after, opts.around].filter((v) => v !== undefined).length;
  if (given > 1) throw badRequest("Ange högst en av before, after och around.");

  let page: MessageRow[];
  if (opts.around) {
    await requireInThread(db, threadId, opts.around, "Meddelandet finns inte i den här tråden.");
    const [centre] = await db.select().from(messages).where(eq(messages.id, opts.around));
    // Fetch up to limit-1 on each side, then split the room: half before, the rest after,
    // and give unused room on one side to the other.
    const room = opts.limit - 1;
    const [older, newer] = await Promise.all([
      pageFrom(db, threadId, "older", opts.around, room),
      pageFrom(db, threadId, "newer", opts.around, room),
    ]);
    let nOlder = Math.min(older.length, Math.floor(room / 2));
    const nNewer = Math.min(newer.length, room - nOlder);
    nOlder = Math.min(older.length, room - nNewer);
    page = [...older.slice(0, nOlder).reverse(), centre!, ...newer.slice(0, nNewer)];
  } else if (opts.after) {
    await requireInThread(db, threadId, opts.after, "Ogiltig sidmarkör.");
    page = await pageFrom(db, threadId, "newer", opts.after, opts.limit);
  } else {
    if (opts.before) await requireInThread(db, threadId, opts.before, "Ogiltig sidmarkör.");
    page = (await pageFrom(db, threadId, "older", opts.before ?? null, opts.limit)).reverse();
  }

  const first = page[0];
  const last = page[page.length - 1];
  let nextBefore: string | null = null;
  let nextAfter: string | null = null;
  if (first && last) {
    [nextBefore, nextAfter] = await Promise.all([
      hasAny(db, threadId, "<", first.id).then((more) => (more ? first.id : null)),
      hasAny(db, threadId, ">", last.id).then((more) => (more ? last.id : null)),
    ]);
  }
  return {
    messages: await withFeedback(db, userId, page),
    nextBefore,
    nextAfter,
    ...(await timelineFor(db, page, group, group ? userId : null, !group && !given ? threadId : undefined)),
  };
}

export async function searchMessages(db: DbOrTx, threadId: string, userId: string, q: string, limit: number) {
  const vector = sql`to_tsvector('swedish', ${messages.text})`;
  const query = sql`websearch_to_tsquery('swedish', ${q})`;
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.threadId, threadId), sql`${vector} @@ ${query}`))
    .orderBy(desc(sql`ts_rank(${vector}, ${query})`), desc(messages.createdAt))
    .limit(limit);
  return withFeedback(db, userId, rows);
}

export async function loadMessage(db: DbOrTx, id: string): Promise<MessageRow> {
  const [row] = await db.select().from(messages).where(eq(messages.id, id));
  if (!row) throw notFound("Meddelandet");
  return row;
}
