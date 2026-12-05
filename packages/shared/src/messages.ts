import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

export const SenderTypeSchema = z.enum(["user", "bot", "system"]);
export type SenderType = z.infer<typeof SenderTypeSchema>;

/**
 * streaming: the bot is still writing it; complete: done; stopped: the run was stopped
 * while writing (text is the partial text); failed: the model call failed mid-message.
 */
export const MessageStatusSchema = z.enum(["streaming", "complete", "stopped", "failed"]);
export type MessageStatus = z.infer<typeof MessageStatusSchema>;

export const FeedbackRatingSchema = z.enum(["up", "down"]);
export type FeedbackRating = z.infer<typeof FeedbackRatingSchema>;

export const MessageSchema = z.object({
  id: IdSchema,
  threadId: IdSchema,
  senderType: SenderTypeSchema,
  senderUserId: IdSchema.nullable(),
  senderBotId: IdSchema.nullable(),
  text: z.string(),
  replyToId: IdSchema.nullable(),
  runId: IdSchema.nullable(),
  status: MessageStatusSchema,
  /** The requesting user's own feedback on this message, if any. */
  feedback: z
    .object({ rating: FeedbackRatingSchema, comment: z.string().nullable() })
    .nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Message = z.infer<typeof MessageSchema>;

/** POST /bots/:id/messages */
export const SendMessageRequestSchema = z.object({
  text: z.string().trim().min(1, "Meddelandet är tomt").max(20000),
  replyToId: IdSchema.optional(),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/**
 * runId is the run that will handle the message: a new run, or the already active run
 * when the message steers it. null when no run started (paused bot, budget, emergency stop);
 * in that case a system message explaining why is also posted to the thread.
 */
export const SendMessageResponseSchema = z.object({
  message: MessageSchema,
  runId: IdSchema.nullable(),
  steered: z.boolean(),
});
export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;

/** GET /bots/:id/messages?before=<messageId>&limit=<1..100> — oldest first. */
export const MessagesQuerySchema = z.object({
  before: IdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type MessagesQuery = z.infer<typeof MessagesQuerySchema>;

export const MessagesResponseSchema = z.object({
  messages: z.array(MessageSchema),
  /** Pass as `before` to fetch older messages; null when there are none. */
  nextBefore: IdSchema.nullable(),
});
export type MessagesResponse = z.infer<typeof MessagesResponseSchema>;

/** GET /bots/:id/messages/search?q= — Postgres full-text search (Swedish), best match first. */
export const SearchMessagesQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type SearchMessagesQuery = z.infer<typeof SearchMessagesQuerySchema>;
export const SearchMessagesResponseSchema = z.object({ messages: z.array(MessageSchema) });
export type SearchMessagesResponse = z.infer<typeof SearchMessagesResponseSchema>;

/** POST /messages/:id/feedback — bot messages only. */
export const FeedbackRequestSchema = z.object({
  rating: FeedbackRatingSchema,
  comment: z.string().trim().max(2000).nullable().optional(),
});
export type FeedbackRequest = z.infer<typeof FeedbackRequestSchema>;
export const FeedbackResponseSchema = z.object({
  message: MessageSchema,
  /** On a new thumbs-down the bot posts a short question asking what went wrong. */
  followUp: MessageSchema.nullable(),
});
export type FeedbackResponse = z.infer<typeof FeedbackResponseSchema>;
