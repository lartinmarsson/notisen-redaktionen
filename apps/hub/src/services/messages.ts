import type { FeedbackRating, Message, MessageStatus, SenderType } from "@redaktionen/shared";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { messageFeedback, messages } from "../db/schema.js";
import { badRequest, notFound } from "../lib/errors.js";
import { publishBot } from "./bots.js";
import { type BotRow, type MessageRow, toMessage } from "./serialize.js";

export const THUMBS_DOWN_FOLLOW_UP =
  "Tack för att du säger till. Vad blev fel? Berätta gärna, så gör jag bättre nästa gång.";

export interface NewMessage {
  threadId: string;
  senderType: SenderType;
  senderUserId?: string | null;
  senderBotId?: string | null;
  text: string;
  replyToId?: string | null;
  runId?: string | null;
  status?: MessageStatus;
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
      replyToId: m.replyToId ?? null,
      runId: m.runId ?? null,
      status: m.status ?? "complete",
    })
    .returning();
  return row!;
}

export function publishMessageCreated(ctx: AppContext, bot: Pick<BotRow, "id" | "ownerId">, row: MessageRow) {
  ctx.realtime.toUser(bot.ownerId, { type: "message.created", botId: bot.id, message: toMessage(row) });
  // A new bot or system message changes the owner's unread count.
  if (row.senderType !== "user") {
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
    .where(
      and(
        eq(messageFeedback.userId, userId),
        inArray(messageFeedback.messageId, ids),
      ),
    );
  return new Map(rows.map((r) => [r.messageId, { rating: r.rating, comment: r.comment }]));
}

export async function withFeedback(db: DbOrTx, userId: string, rows: MessageRow[]): Promise<Message[]> {
  const fb = await feedbackFor(db, userId, rows.map((r) => r.id));
  return rows.map((r) => toMessage(r, fb.get(r.id) ?? null));
}

export async function listMessages(
  db: DbOrTx,
  threadId: string,
  userId: string,
  opts: { before?: string; limit: number },
) {
  let cursor: MessageRow | undefined;
  if (opts.before) {
    [cursor] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.id, opts.before), eq(messages.threadId, threadId)));
    if (!cursor) throw badRequest("Ogiltig sidmarkör.");
  }
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.threadId, threadId),
        cursor
          ? or(
              lt(messages.createdAt, cursor.createdAt),
              and(eq(messages.createdAt, cursor.createdAt), lt(messages.id, cursor.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(opts.limit + 1);
  const hasMore = rows.length > opts.limit;
  const page = rows.slice(0, opts.limit).reverse();
  return {
    messages: await withFeedback(db, userId, page),
    nextBefore: hasMore && page[0] ? page[0].id : null,
  };
}

export async function searchMessages(
  db: DbOrTx,
  threadId: string,
  userId: string,
  q: string,
  limit: number,
) {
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
