import {
  CancelQueuedMessageQuerySchema,
  EditQueuedMessageRequestSchema,
  type FeedbackResponse,
  FeedbackRequestSchema,
  MessagesQuerySchema,
  type MessagesResponse,
  type QueuedMessageResponse,
  type QueuedMessagesResponse,
  SearchMessagesQuerySchema,
  type SearchMessagesResponse,
  SendMessageRequestSchema,
  type SendMessageResponse,
} from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import { z } from "zod";
import { relayPreview } from "../automation/relay-preview.js";
import type { AppContext } from "../context.js";
import { messageFeedback } from "../db/schema.js";
import { badRequest, forbidden } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { assertUsableModel, loadBot, loadOwnedBot, markThreadRead, privateThreadId, publishBot } from "../services/bots.js";
import {
  insertMessageRow,
  listMessages,
  loadMessage,
  publishMessageCreated,
  searchMessages,
  THUMBS_DOWN_FOLLOW_UP,
  withFeedback,
} from "../services/messages.js";
import { toMessage } from "../services/serialize.js";
import { changeQueuedMessage, listQueuedMessages } from "../services/queued-messages.js";
import { attachments } from "../files/workspace.js";

export function registerMessageRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.post("/bots/:id/relay-preview", async (req, reply) => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const { ids } = parse(z.object({ ids: z.array(z.uuid()).min(1).max(100) }).strict(), req.body);
    reply.header("Cache-Control", "private, no-store");
    return relayPreview(ctx, bot.id, user.id, ids);
  });

  app.get("/bots/:id/messages", async (req): Promise<MessagesResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const q = parse(MessagesQuerySchema, req.query);
    return listMessages(db, await privateThreadId(db, bot.id), user.id, q);
  });

  app.get("/bots/:id/queued-messages", async (req, reply): Promise<QueuedMessagesResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    reply.header("Cache-Control", "private, no-store");
    return { messages: await listQueuedMessages(db, bot) };
  });

  app.patch("/bots/:id/queued-messages/:messageId", async (req): Promise<QueuedMessageResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    const id = paramId(req.params, "Meddelandet", "messageId");
    return { message: await changeQueuedMessage(ctx, bot, id, parse(EditQueuedMessageRequestSchema, req.body)) };
  });

  app.delete("/bots/:id/queued-messages/:messageId", async (req): Promise<QueuedMessageResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    const id = paramId(req.params, "Meddelandet", "messageId");
    return { message: await changeQueuedMessage(ctx, bot, id, parse(CancelQueuedMessageQuerySchema, req.query)) };
  });

  app.get("/bots/:id/messages/search", async (req): Promise<SearchMessagesResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const q = parse(SearchMessagesQuerySchema, req.query);
    return { messages: await searchMessages(db, await privateThreadId(db, bot.id), user.id, q.q, q.limit) };
  });

  app.post("/bots/:id/messages", async (req, reply): Promise<SendMessageResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const input = parse(SendMessageRequestSchema, req.body);
    if (input.tier && input.modelId) throw badRequest("Lås meddelandet till en nivå eller en modell, inte båda.");
    if (input.modelId) await assertUsableModel(db, input.modelId);
    if (input.replyToId) {
      const target = await loadMessage(db, input.replyToId).catch(() => null);
      if (!target || target.threadId !== (await privateThreadId(db, bot.id))) {
        throw badRequest("Meddelandet du svarar på finns inte i den här tråden.");
      }
    }
    // Writing in the thread means the owner has seen everything in it so far.
    await markThreadRead(db, await privateThreadId(db, bot.id), user.id);
    const files = await attachments(ctx.config.dataDir, user.id, input.files ?? []);
    const result = await ctx.engine.handleUserMessage(user, bot, { ...input, files });
    await publishBot(ctx, bot.id);
    reply.code(201);
    return { message: toMessage(result.message), runId: result.runId, steered: result.steered };
  });

  app.post("/messages/:id/feedback", async (req): Promise<FeedbackResponse> => {
    const user = requireUser(req);
    const message = await loadMessage(db, paramId(req.params, "Meddelandet"));
    if (message.senderType !== "bot" || !message.senderBotId || message.kind === "ack") {
      throw badRequest("Det går bara att ge omdöme om botens meddelanden.");
    }
    const bot = await loadBot(db, message.senderBotId);
    if (bot.ownerId !== user.id) throw forbidden("Bara botens ägare kan ge omdöme.");
    const input = parse(FeedbackRequestSchema, req.body);

    const [previous] = await db
      .select()
      .from(messageFeedback)
      .where(and(eq(messageFeedback.messageId, message.id), eq(messageFeedback.userId, user.id)));
    await db
      .insert(messageFeedback)
      .values({ messageId: message.id, userId: user.id, rating: input.rating, comment: input.comment ?? null })
      .onConflictDoUpdate({
        target: [messageFeedback.messageId, messageFeedback.userId],
        set: { rating: input.rating, comment: input.comment ?? null, updatedAt: new Date() },
      });

    let followUp = null;
    if (input.rating === "down" && previous?.rating !== "down") {
      const row = await insertMessageRow(db, {
        threadId: message.threadId,
        senderType: "bot",
        senderBotId: bot.id,
        text: THUMBS_DOWN_FOLLOW_UP,
        replyToId: message.id,
      });
      publishMessageCreated(ctx, bot, row);
      followUp = toMessage(row);
    }
    const [view] = await withFeedback(db, user.id, [await loadMessage(db, message.id)]);
    return { message: view!, followUp };
  });
}
