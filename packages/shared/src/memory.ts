import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

/** Personal and company facts reach this owner's bots only. Sections further restrict visibility. */
export const MemoryScopeSchema = z.enum(["bot", "user", "section", "company"]);
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;
export const MemoryStateSchema = z.enum(["active", "archived", "trash", "history"]);
export type MemoryState = z.infer<typeof MemoryStateSchema>;

/**
 * M1: "auto" = picked out in the background from what the person wrote; "request" = saved by the bot (remember);
 * "import" = pasted by the person from another AI assistant's memory (POST /memory/import).
 */
export const MemoryCreatedBySchema = z.enum(["auto", "request", "import", "manual"]);
export type MemoryCreatedBy = z.infer<typeof MemoryCreatedBySchema>;

export const MemoryNoteSchema = z.object({
  /** Private answers for the selected bot. Feedback describes the answer as a whole. */
  evidence: z.object({
    supplied: z.number().int(), up: z.number().int(), down: z.number().int(),
    corrected: z.number().int(), linked: z.number().int(), prioritized: z.boolean(),
  }).optional(),
  id: IdSchema,
  scope: MemoryScopeSchema,
  /** Set when scope is "bot". */
  botId: IdSchema.nullable(),
  sectionId: IdSchema.nullable().default(null),
  /** The original bot or section is no longer owned. Only shown in the owner's unfiltered views. */
  orphaned: z.boolean().default(false),
  protected: z.boolean().default(false),
  expiresAt: TimestampSchema.nullable().default(null),
  archivedAt: TimestampSchema.nullable().default(null),
  trashedAt: TimestampSchema.nullable().default(null),
  reason: z.string().nullable().default(null),
  replacedById: IdSchema.nullable().default(null),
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

/** GET /memory — active by default. With botId, restrict to that bot's audience.
 * The trash view and restore window last 30 days. No maintenance operation permanently deletes notes. */
export const MemoryQuerySchema = z.object({
  botId: IdSchema.optional(),
  scope: MemoryScopeSchema.optional(),
  state: MemoryStateSchema.optional(),
});
export const MemoryResponseSchema = z.object({ notes: z.array(MemoryNoteSchema) });
export type MemoryResponse = z.infer<typeof MemoryResponseSchema>;

/** The server resolves the section through the selected bot. */
export const CreateMemoryRequestSchema = z.object({
  botId: IdSchema,
  scope: MemoryScopeSchema,
  text: z.string().trim().min(1).max(2000),
  protected: z.boolean().optional(),
  expiresAt: TimestampSchema.nullable().optional(),
  expectedSectionId: IdSchema.nullable().optional(),
});
export type CreateMemoryRequest = z.infer<typeof CreateMemoryRequestSchema>;

/** PATCH /memory/:id. Requiring at least one recognized field also rejects accidental no-ops. */
export const UpdateMemoryRequestSchema = CreateMemoryRequestSchema.partial().extend({
  action: z.enum(["archive", "restore", "trash"]).optional(),
  expectedUpdatedAt: TimestampSchema.optional(),
}).refine(value => Object.keys(value).some(k => k !== "expectedUpdatedAt" && k !== "expectedSectionId"), "Välj en ändring.");
export type UpdateMemoryRequest = z.infer<typeof UpdateMemoryRequestSchema>;
export const MemoryNoteResponseSchema = z.object({ note: MemoryNoteSchema });
export type MemoryNoteResponse = z.infer<typeof MemoryNoteResponseSchema>;

/**
 * POST /memory/import — the person pastes what another AI assistant has stored about them; each entry becomes a
 * user-scope note (createdBy "import"). Entries that match an active user-scope note are skipped.
 */
export const ImportMemoryRequestSchema = z.object({ text: z.string().trim().min(1).max(200_000) });
export type ImportMemoryRequest = z.infer<typeof ImportMemoryRequestSchema>;
export const ImportMemoryResponseSchema = z.object({
  added: z.number().int(),
  /** Already in memory, or repeated in the pasted text. */
  duplicates: z.number().int(),
  /** Entries left out because the paste held more than one import takes. */
  overLimit: z.number().int(),
});
export type ImportMemoryResponse = z.infer<typeof ImportMemoryResponseSchema>;
