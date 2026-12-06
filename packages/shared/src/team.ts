import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";
import { ApprovalSchema } from "./approvals.js";
import { BotNameSchema, BotPublicSchema, BotStatusSchema } from "./bots.js";

/**
 * Milestone 8 step A: team management. Admins see every bot (U-07) and move or archive a person's bots
 * (U-08); an owner names a substitute who may decide approval cards while they are away (G-04).
 */

// ------------------------------------------------------------------ the admin's bot list (U-07)

/** Why a bot starts no new work right now (null: it can work). The same reasons as the engine's. */
export const BotBlockedReasonSchema = z.enum(["emergency", "archived", "owner_inactive", "paused", "no_model", "budget"]);
export type BotBlockedReason = z.infer<typeof BotBlockedReasonSchema>;

/**
 * One bot as an admin sees it: the public profile (as colleagues see it) plus operational facts. Never the DM,
 * memory, instructions, tools or connections (U-04): an admin runs the team, not the bots' contents.
 */
export const AdminBotSchema = BotPublicSchema.extend({
  /** false: the owner is deactivated (the bot takes no new work until it is moved or the owner is back). */
  ownerActive: z.boolean(),
  paused: z.boolean(),
  isPrimary: z.boolean(),
  blockedReason: BotBlockedReasonSchema.nullable(),
  modelId: IdSchema.nullable(),
  /** The model's display name; null without a model. */
  modelName: z.string().nullable(),
  /** The latest entry in the bot's activity log (a task, a tool call, a card …); null if none. */
  lastActivityAt: TimestampSchema.nullable(),
  /** The cost of the bot's tasks started in the last 30 days (USD). */
  costUsd30d: z.number(),
  createdAt: TimestampSchema,
});
export type AdminBot = z.infer<typeof AdminBotSchema>;

const BoolQuery = z.enum(["true", "false"]).transform((v) => v === "true");

/**
 * GET /admin/bots — every bot, archived included, ordered by name (case-insensitive) then id. Filters combine.
 * Page with `cursor` (opaque, from `nextCursor`; null on the last page).
 */
export const AdminBotsQuerySchema = z.object({
  ownerId: IdSchema.optional(),
  /** Part of the bot's name (case-insensitive). */
  q: z.string().trim().max(60).optional(),
  status: BotStatusSchema.optional(),
  archived: BoolQuery.optional(),
  paused: BoolQuery.optional(),
  /** false: only bots whose owner is deactivated. */
  ownerActive: BoolQuery.optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdminBotsQuery = z.infer<typeof AdminBotsQuerySchema>;

export const AdminBotsResponseSchema = z.object({ bots: z.array(AdminBotSchema), nextCursor: z.string().nullable() });
export type AdminBotsResponse = z.infer<typeof AdminBotsResponseSchema>;

/** GET /admin/users/:id/bots — all of the person's bots (archived included), by name. */
export const AdminUserBotsResponseSchema = z.object({ bots: z.array(AdminBotSchema) });
export type AdminUserBotsResponse = z.infer<typeof AdminUserBotsResponseSchema>;

export const AdminBotResponseSchema = z.object({ bot: AdminBotSchema });
export type AdminBotResponse = z.infer<typeof AdminBotResponseSchema>;

/** Which of a person's bots: a list, or all of them (archived included). Exactly one of the two. */
const BotSelection = {
  botIds: z.array(IdSchema).min(1).max(100).optional(),
  all: z.literal(true).optional(),
};
const oneSelection = (v: { botIds?: string[]; all?: true }) => (v.botIds ? 1 : 0) + (v.all ? 1 : 0) === 1;
const SELECTION_MESSAGE = "Ange antingen botIds eller all: true.";

/**
 * POST /admin/users/:id/bots/transfer — moves bots from the person `:id` to `toUserId` (U-08). Works whether `:id` is
 * deactivated or active. The receiver must be active. `renames` gives a new name to a bot whose name the receiver
 * already uses (409 `bot_name_taken` lists them with a suggestion). `overrideCap`: the admin lets the receiver go
 * over the bot cap (B-18; 409 `bot_limit_reached` otherwise).
 */
export const TransferBotsRequestSchema = z
  .object({
    ...BotSelection,
    toUserId: IdSchema,
    renames: z.record(IdSchema, BotNameSchema).optional(),
    overrideCap: z.boolean().optional(),
  })
  .refine(oneSelection, { message: SELECTION_MESSAGE });
export type TransferBotsRequest = z.infer<typeof TransferBotsRequestSchema>;

/** One moved bot. Files: attachments in its thread copied into the new owner's workspace (see README). */
export const TransferredBotSchema = z.object({
  botId: IdSchema,
  name: z.string(),
  /** The name it had before, when `renames` changed it; null otherwise. */
  previousName: z.string().nullable(),
  fromUserId: IdSchema,
  toUserId: IdSchema,
  filesCopied: z.number().int(),
  /** Attachments that could not be copied (missing, or the new owner's workspace is full). */
  filesSkipped: z.number().int(),
});
export type TransferredBot = z.infer<typeof TransferredBotSchema>;

export const TransferBotsResponseSchema = z.object({ transferred: z.array(TransferredBotSchema), bots: z.array(AdminBotSchema) });
export type TransferBotsResponse = z.infer<typeof TransferBotsResponseSchema>;

/** 409 `bot_name_taken` (error.nameConflicts): the receiver already has a bot with this name. */
export const BotNameConflictSchema = z.object({ botId: IdSchema, name: z.string(), suggestedName: z.string() });
export type BotNameConflict = z.infer<typeof BotNameConflictSchema>;

/**
 * POST /admin/users/:id/bots/archive and …/unarchive — the person's selected bots. Unarchiving respects the owner's
 * bot cap unless `overrideCap`.
 */
export const AdminBotsActionRequestSchema = z
  .object({ ...BotSelection, overrideCap: z.boolean().optional() })
  .refine(oneSelection, { message: SELECTION_MESSAGE });
export type AdminBotsActionRequest = z.infer<typeof AdminBotsActionRequestSchema>;

/** POST /admin/bots/:id/unarchive (and archive; the body is optional). */
export const AdminBotActionRequestSchema = z.object({ overrideCap: z.boolean().optional() });
export type AdminBotActionRequest = z.infer<typeof AdminBotActionRequestSchema>;

// ------------------------------------------------------------------ substitutes (G-04)

/** YYYY-MM-DD, a day in Europe/Stockholm. */
export const LocalDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum skrivs ÅÅÅÅ-MM-DD");

/**
 * A substitute: another active person who may decide the owner's approval cards — for all the owner's bots
 * (`botId` null) or for one bot. A bot's own substitute replaces the general one for that bot. `from`/`to`
 * (both optional, inclusive, Stockholm days) limit when it applies; without them it always applies.
 */
export const SubstituteSchema = z.object({
  id: IdSchema,
  ownerId: IdSchema,
  ownerName: z.string(),
  botId: IdSchema.nullable(),
  botName: z.string().nullable(),
  substituteId: IdSchema,
  substituteName: z.string(),
  from: LocalDateSchema.nullable(),
  to: LocalDateSchema.nullable(),
  /** The instants the days mean: from 00:00 on `from`, to 24:00 on `to` (Stockholm). */
  startsAt: TimestampSchema.nullable(),
  endsAt: TimestampSchema.nullable(),
  /** It applies right now (in its period; the substitute is active). */
  activeNow: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Substitute = z.infer<typeof SubstituteSchema>;

/** GET /substitutes — the ones you named (`mine`) and the ones naming you (`forMe`). */
export const SubstitutesResponseSchema = z.object({ mine: z.array(SubstituteSchema), forMe: z.array(SubstituteSchema) });
export type SubstitutesResponse = z.infer<typeof SubstitutesResponseSchema>;

/** PUT /substitutes — sets (creates or replaces) the substitute for all your bots (`botId` null) or for one bot. */
export const SetSubstituteRequestSchema = z.object({
  botId: IdSchema.nullable(),
  substituteId: IdSchema,
  from: LocalDateSchema.nullable().optional(),
  to: LocalDateSchema.nullable().optional(),
});
export type SetSubstituteRequest = z.infer<typeof SetSubstituteRequestSchema>;

export const SubstituteResponseSchema = z.object({ substitute: SubstituteSchema });
export type SubstituteResponse = z.infer<typeof SubstituteResponseSchema>;

/** Whose card a substitute sees: the owner and the bot (public facts only). */
export const SubstituteForSchema = z.object({ ownerId: IdSchema, ownerName: z.string(), botName: z.string() });
export type SubstituteFor = z.infer<typeof SubstituteForSchema>;

/** A card you may decide as a substitute (pending), or one you decided as a substitute. */
export const SubstituteApprovalSchema = z.object({ approval: ApprovalSchema, substituteFor: SubstituteForSchema });
export type SubstituteApproval = z.infer<typeof SubstituteApprovalSchema>;

/**
 * GET /substitutes/approvals?status=pending|decided — pending: the cards you may decide now (newest first);
 * decided: the ones you decided as a substitute (newest first, at most 100).
 */
export const SubstituteApprovalsQuerySchema = z.object({ status: z.enum(["pending", "decided"]).default("pending") });
export const SubstituteApprovalsResponseSchema = z.object({ items: z.array(SubstituteApprovalSchema) });
export type SubstituteApprovalsResponse = z.infer<typeof SubstituteApprovalsResponseSchema>;
