import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

/** bot: belongs to one bot. user: facts about the person, visible to all of that person's bots. */
export const MemoryScopeSchema = z.enum(["bot", "user"]);
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

/** M1: "auto" = picked out in the background from what the person wrote; "request" = saved by the bot (remember). */
export const MemoryCreatedBySchema = z.enum(["auto", "request"]);
export type MemoryCreatedBy = z.infer<typeof MemoryCreatedBySchema>;

export const MemoryNoteSchema = z.object({
  id: IdSchema,
  scope: MemoryScopeSchema,
  /** Set when scope is "bot". */
  botId: IdSchema.nullable(),
  /** The bot whose run wrote the note. */
  createdByBotId: IdSchema.nullable(),
  text: z.string(),
  sourceMessageId: IdSchema.nullable(),
  /** First ~200 characters of the source message (null if the source was deleted). */
  sourceExcerpt: z.string().nullable(),
  sourceAt: TimestampSchema.nullable(),
  replacesId: IdSchema.nullable(),
  createdBy: MemoryCreatedBySchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type MemoryNote = z.infer<typeof MemoryNoteSchema>;

/**
 * GET /memory?botId=&scope= — the logged-in user's active notes (superseded notes are
 * excluded). With botId: user-scope notes plus that bot's notes, i.e. what the bot sees.
 */
export const MemoryQuerySchema = z.object({
  botId: IdSchema.optional(),
  scope: MemoryScopeSchema.optional(),
});
export const MemoryResponseSchema = z.object({ notes: z.array(MemoryNoteSchema) });
export type MemoryResponse = z.infer<typeof MemoryResponseSchema>;

/** PATCH /memory/:id */
export const UpdateMemoryRequestSchema = z.object({ text: z.string().trim().min(1).max(2000) });
export type UpdateMemoryRequest = z.infer<typeof UpdateMemoryRequestSchema>;
export const MemoryNoteResponseSchema = z.object({ note: MemoryNoteSchema });
export type MemoryNoteResponse = z.infer<typeof MemoryNoteResponseSchema>;
