import type { CancelQueuedMessageQuery, EditQueuedMessageRequest } from "@redaktionen/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, messages, runQueue } from "../db/schema.js";
import { badRequest, conflict } from "../lib/errors.js";
import { privateThreadId, publishBot, recomputeBotStatus } from "./bots.js";
import { publishMessageCompleted, STOP_WORDS } from "./messages.js";
import { type BotRow, toMessage } from "./serialize.js";

// The presence of a user row without a run is not proof of a pending chat.
// In particular, decisions have a reserved run id in the queue, not yet on the message.
function editableRows(db: DbOrTx, bot: BotRow, threadId: string, messageId?: string) {
  return db.select({ id: runQueue.id, message: messages }).from(runQueue)
    .innerJoin(messages, eq(messages.id, runQueue.messageId))
    .innerJoin(bots, eq(bots.id, runQueue.botId))
    .where(and(
      eq(bots.id, bot.id), eq(bots.ownerId, bot.ownerId), eq(bots.archived, false),
      eq(runQueue.threadId, threadId), eq(runQueue.trigger, "message"), eq(runQueue.status, "waiting"),
      isNull(runQueue.runId), messageId ? eq(runQueue.messageId, messageId) : undefined,
      eq(messages.threadId, threadId), eq(messages.senderType, "user"), eq(messages.senderUserId, bot.ownerId),
      eq(messages.kind, "chat"), eq(messages.status, "complete"), eq(messages.steered, false),
      eq(messages.superseded, false), isNull(messages.runId), isNull(messages.slack), isNull(messages.reportDecision),
      isNull(messages.addressedBotIds), isNull(messages.systemKind), isNull(messages.exchangeId),
      isNull(messages.suggestionId), isNull(messages.routineId), isNull(messages.webhookId),
    ))
    .orderBy(asc(runQueue.createdAt), asc(runQueue.id));
}

export async function listQueuedMessages(db: DbOrTx, bot: BotRow) {
  const rows = await editableRows(db, bot, await privateThreadId(db, bot.id));
  return rows.map(({ message }) => toMessage(message));
}

export async function changeQueuedMessage(
  ctx: AppContext, bot: BotRow, messageId: string, input: EditQueuedMessageRequest | CancelQueuedMessageQuery,
) {
  const threadId = await privateThreadId(ctx.db, bot.id);
  const text = "text" in input ? input.text : null;
  if (text !== null && STOP_WORDS.test(text)) {
    throw badRequest("Skicka ett stopp direkt i chatten eller ta bort meddelandet ur kön.");
  }
  const row = await ctx.db.transaction(async tx => {
    // The engine locks the queue before attaching a burst of messages. Lock both
    // in the same order, including the message whose text another tab can edit.
    const [item] = await editableRows(tx, bot, threadId, messageId).for("update", { of: [runQueue, messages] });
    if (!item) throw conflict("Meddelandet väntar inte längre i kön.");
    const previous = item.message.updatedAt.getTime();
    if (Date.parse(input.expectedUpdatedAt) !== previous) throw conflict("Meddelandet har ändrats. Läs den senaste versionen först.");
    if (text === null) await tx.update(runQueue).set({ status: "cancelled" }).where(eq(runQueue.id, item.id));
    const [changed] = await tx.update(messages).set({
      ...(text === null ? { status: "stopped" as const } : { text }),
      // The client sees milliseconds even if the original DB timestamp had more precision.
      updatedAt: new Date(Math.max(Date.now(), previous + 1)),
    }).where(eq(messages.id, item.message.id)).returning();
    if (text === null) await recomputeBotStatus(tx, bot.id, "working");
    return changed!;
  });

  // The change is durable even if a socket fails. A cancellation must still
  // release the next job, including a decision waiting behind this message.
  try { publishMessageCompleted(ctx, bot, row); }
  catch { console.warn("Could not broadcast queued message", row.id); }
  if (text === null) {
    await ctx.engine.drain(threadId).catch(() => console.error("Could not resume queue after cancellation", threadId));
    await publishBot(ctx, bot.id).catch(() => console.warn("Could not broadcast queue count", bot.id));
  }
  return toMessage(row);
}
