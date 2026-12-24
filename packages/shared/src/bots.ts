import { z } from "zod";
import { BotCompetenciesSchema } from "./bot-competencies.js";
import { IdSchema, TimestampSchema } from "./common.js";

export const BotStatusSchema = z.enum(["idle", "working", "waiting", "error"]);
export type BotStatus = z.infer<typeof BotStatusSchema>;

/**
 * Model tiers (B-04): Lätt (light), Standard, Tung (heavy). The bot's `modelId` is Standard; a
 * missing light or heavy model uses Standard.
 */
export const ModelTierSchema = z.enum(["light", "standard", "heavy"]);
export type ModelTier = z.infer<typeof ModelTierSchema>;

/**
 * Self-check before delivery (L-01): off, scheduled (routines and webhook triggers only) or
 * always (every task).
 */
export const SelfCheckModeSchema = z.enum(["off", "scheduled", "always"]);
export type SelfCheckMode = z.infer<typeof SelfCheckModeSchema>;

/**
 * M7 step B: how the bot's connector tools reach the model. "all": every tool's schema in every model
 * call (as before). "search": the model gets a search_tools tool and a tool it finds becomes callable
 * for the rest of the run. "auto" (default): "search" once the bot's connector tools exceed the
 * hub's threshold (see BotToolLoading). UI text for search: "Verktyg laddas vid behov (sökning)".
 */
export const ToolLoadingSchema = z.enum(["all", "search", "auto"]);
export type ToolLoading = z.infer<typeof ToolLoadingSchema>;

const ColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Färgen måste anges som #rrggbb");

/** An optional detail on a circle. Older clients still see a normal circle. */
export const AvatarAccessorySchema = z.enum(["glasses", "headset", "magnifier", "antenna", "hardhat", "camera", "tie"]);
export type AvatarAccessory = z.infer<typeof AvatarAccessorySchema>;
export const ACCESSORY_COLORS: Record<AvatarAccessory, string> = {
  glasses: "#FFD276", headset: "#FFA58D", magnifier: "#C5B0FF", antenna: "#8EDBC0",
  hardhat: "#94D3FF", camera: "#F4A8CE", tie: "#AEBCFF",
};

function avatarSchema<T extends typeof ColorSchema | z.ZodOptional<typeof ColorSchema>>(color: T) {
  return z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("shape"),
      shape: z.enum(["circle", "square", "triangle", "hexagon", "star", "diamond"]),
      accessory: AvatarAccessorySchema.optional(),
      color,
    }).refine((a) => !a.accessory || a.shape === "circle", "Yrkesdetaljer kan bara användas på en cirkel."),
    z.object({ kind: z.literal("initial"), initial: z.string().min(1).max(2), color }),
  ]);
}
export const AvatarSchema = avatarSchema(ColorSchema);
export type Avatar = z.infer<typeof AvatarSchema>;

/**
 * An avatar when creating a bot: like Avatar, but the colour may be left out. Without a colour
 * (or without an avatar) the hub picks the first palette colour none of the person's other active
 * bots uses, else the least used one, so a person's bots tell apart.
 */
export const AvatarInputSchema = avatarSchema(ColorSchema.optional());
export type AvatarInput = z.infer<typeof AvatarInputSchema>;

export const BotNameSchema = z.string().trim().min(2, "Namnet måste ha minst 2 tecken").max(30, "Namnet får ha högst 30 tecken");

/**
 * Självständighet: how often the bot stops to ask its owner. One choice per bot, set only by the owner.
 * - ask ("Frågar ofta"): every default card.
 * - independent ("Självständig"): Fri surfning – no card for an address the bot built itself, nor for click,
 *   type and key in the browser. What leaves the house (mail, a post, an app's sending tool) still asks.
 * - free ("Kör fritt"): as independent, and what at most sends runs without a card too.
 * Unchanged at every level: G-06 is never done; delete, pay/book and sign ask; a strong login asks (G-08); a
 * proposal (new bot, settings, app, routine, skill) asks (L-08); memory after outside content asks (M-04); an
 * app tool no admin has reviewed asks; a colleague's bot never makes mine write unseen (S-12); a scan stays
 * read-only; and a rule the owner stored for one tool wins over the level.
 */
export const BotAutonomySchema = z.enum(["ask", "independent", "free"]);
export type BotAutonomy = z.infer<typeof BotAutonomySchema>;

/** Full bot, only ever returned to its owner. */
export const BotSchema = z.object({
  id: IdSchema,
  ownerId: IdSchema,
  name: z.string(),
  label: z.string().nullable(),
  area: z.string().nullable(),
  instructions: z.string().nullable(),
  avatar: AvatarSchema,
  /** The Standard tier's model. */
  modelId: IdSchema.nullable(),
  /** The Lätt (light) tier's model; null = uses Standard. */
  lightModelId: IdSchema.nullable(),
  /** The Tung (heavy) tier's model; null = uses Standard. */
  heavyModelId: IdSchema.nullable(),
  /**
   * Fallback per tier (B-07): used when the tier's model does not answer (network error, HTTP 5xx
   * or 429 after one retry) before anything has streamed. A missing light/heavy fallback uses
   * the Standard fallback.
   */
  lightFallbackModelId: IdSchema.nullable(),
  standardFallbackModelId: IdSchema.nullable(),
  heavyFallbackModelId: IdSchema.nullable(),
  /** Allow the admin's default reserve when the bot has no applicable reserve of its own. */
  useDefaultFallback: z.boolean().default(true),
  /** Pilot for owner-directed memory and compact recall, enabled per bot. */
  smartMemory: z.boolean().default(false),
  /** Lock (B-08): every task of the bot runs on this tier (unless a message or routine locks otherwise). */
  lockedTier: ModelTierSchema.nullable(),
  /** Lock (B-08) on one model; beats lockedTier. At most one of the two is set. */
  lockedModelId: IdSchema.nullable(),
  /** Self-check before delivery (L-01). Default "scheduled". */
  selfCheck: SelfCheckModeSchema,
  status: BotStatusSchema,
  /** Swedish explanation of the last failure while status is "error". */
  errorMessage: z.string().nullable(),
  /** When the bot went into "error" (ISO), so an old failure is not read as a current one; null otherwise. */
  errorAt: z.string().nullable().optional(),
  /**
   * True when the bot needs its owner: waiting for approval, in error, or a connector it may
   * use needs the owner to sign in again (see connectorsNeedingAuth).
   */
  attention: z.boolean(),
  /** Connectors this bot has access to whose owner connection needs signing in again. */
  connectorsNeedingAuth: z.array(IdSchema),
  paused: z.boolean(),
  archived: z.boolean(),
  pinned: z.boolean(),
  /** The owner's own section in the sidebar (sorting only, see sections.ts); null = none. */
  sectionId: IdSchema.nullable().optional(),
  hidden: z.boolean(),
  isPrimary: z.boolean(),
  /** The scan (P-01) is on; see GET /bots/:id/scan. */
  scanEnabled: z.boolean(),
  /** Private to the owner, so the first task suggestions need no extra request. */
  competencies: BotCompetenciesSchema.optional(),
  /**
   * The bot may use the browser (W-02). Off by default; only the owner turns it on
   * (PATCH /bots/:id { browserEnabled }) — no tool can (L-08). Off: no browser tools are offered.
   */
  browserEnabled: z.boolean(),
  /**
   * Fri surfning: the leak guard no longer asks before an address the bot built itself (web_fetch,
   * browser_open; a scan or reflection still refuses), and browser click/type/key go through on every
   * site as if it had a site rule — except sites with a strong login (G-08), which still ask. Off by
   * default; only the owner sets it (PATCH /bots/:id { freeBrowsing }) — no tool can (L-08). A copy
   * starts with it off.
   */
  freeBrowsing: z.boolean(),
  /** How often the bot asks its owner; see BotAutonomySchema. A copy and a moved bot start at "ask". */
  autonomy: BotAutonomySchema,
  /**
   * M1: after the owner's own messages in the bot's DM, a background call picks out lasting facts and saves them
   * (createdBy "auto"). On by default; only the owner sets it (PATCH /bots/:id { autoMemory }) — no tool can.
   */
  autoMemory: z.boolean(),
  /** M7 step B: see ToolLoadingSchema; the mode in effect is in GET /bots/:id/tools (toolLoading). */
  toolLoading: ToolLoadingSchema,
  notifications: z.boolean(),
  dailyBudgetUsd: z.number().nullable(),
  /** Cost so far today (Europe/Stockholm calendar day). */
  spentTodayUsd: z.number(),
  threadId: IdSchema,
  /** Bot and system messages in the thread after the owner's read marker. */
  unreadCount: z.number().int().min(0),
  /** Private messages still waiting to start, excluding separately tracked decisions. */
  queuedMessages: z.number().int().min(0).optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Bot = z.infer<typeof BotSchema>;

/** What colleagues (anyone but the owner) may see. Never instructions, memory or messages. */
export const BotPublicSchema = z.object({
  id: IdSchema,
  ownerId: IdSchema,
  ownerName: z.string(),
  name: z.string(),
  label: z.string().nullable(),
  area: z.string().nullable(),
  avatar: AvatarSchema,
  status: BotStatusSchema,
  /** Archived bots are left out of GET /bots/colleagues; drop one when this turns true. */
  archived: z.boolean(),
});
export type BotPublic = z.infer<typeof BotPublicSchema>;

/** POST /bots */
export const CreateBotRequestSchema = z.object({
  name: BotNameSchema,
  /** Ready-made bots start without inherited apps. Later changes use the owner's scan settings. */
  competencies: BotCompetenciesSchema.optional(),
  startWithoutApps: z.boolean().optional(),
  label: z.string().trim().max(60).nullable().optional(),
  area: z.string().trim().max(300).nullable().optional(),
  instructions: z.string().max(20000).nullable().optional(),
  /** Without it, or without its colour, the hub picks a colour the person's other bots do not use (AvatarInputSchema). */
  avatar: AvatarInputSchema.optional(),
  /** Defaults to the configured default model. */
  modelId: IdSchema.optional(),
  isPrimary: z.boolean().optional(),
  pinned: z.boolean().optional(),
  hidden: z.boolean().optional(),
  notifications: z.boolean().optional(),
  dailyBudgetUsd: z.number().positive().nullable().optional(),
  /** Model tiers (see BotSchema). null clears. */
  lightModelId: IdSchema.nullable().optional(),
  heavyModelId: IdSchema.nullable().optional(),
  lightFallbackModelId: IdSchema.nullable().optional(),
  standardFallbackModelId: IdSchema.nullable().optional(),
  heavyFallbackModelId: IdSchema.nullable().optional(),
  useDefaultFallback: z.boolean().optional(),
  smartMemory: z.boolean().optional(),
  /** Setting one lock clears the other (sending both non-null is a 400). */
  lockedTier: ModelTierSchema.nullable().optional(),
  lockedModelId: IdSchema.nullable().optional(),
  selfCheck: SelfCheckModeSchema.optional(),
  /** M7 step B. Default "auto". */
  toolLoading: ToolLoadingSchema.optional(),
});
export type CreateBotRequest = z.infer<typeof CreateBotRequestSchema>;

/** Fri surfning applies to the bot: the old switch, or any level above "ask". */
export function browsesFreely(bot: { freeBrowsing: boolean; autonomy: BotAutonomy }): boolean {
  return bot.freeBrowsing || bot.autonomy !== "ask";
}

/** The level as the owner sees it: the old Fri surfning switch counts as "independent". */
export function autonomyLevel(bot: { freeBrowsing: boolean; autonomy: BotAutonomy }): BotAutonomy {
  return bot.autonomy === "ask" && bot.freeBrowsing ? "independent" : bot.autonomy;
}

/** PATCH /bots/:id — all fields optional. Changing modelId never touches memory or history. */
export const UpdateBotRequestSchema = CreateBotRequestSchema.omit({ competencies: true, startWithoutApps: true }).partial().extend({
  /** A changed avatar is given whole, colour included. */
  avatar: AvatarSchema.optional(),
  /** One of the owner's own sections, or null for none. Only this route: a bot cannot move bots. */
  sectionId: IdSchema.nullable().optional(),
  modelId: IdSchema.optional(),
  /** Only the owner (this route); see BotSchema.browserEnabled. */
  browserEnabled: z.boolean().optional(),
  /** Only the owner (this route); see BotSchema.freeBrowsing. */
  freeBrowsing: z.boolean().optional(),
  /** Only the owner (this route); see BotAutonomySchema. No tool can set it (L-08). */
  autonomy: BotAutonomySchema.optional(),
  /** Only the owner (this route); see BotSchema.autoMemory. */
  autoMemory: z.boolean().optional(),
});
export type UpdateBotRequest = z.infer<typeof UpdateBotRequestSchema>;

/**
 * POST /bots/:id/duplicate (B-14, M8 step B) — the owner copies one of their bots. Without `name` the copy is
 * called "<namn> (kopia)" (numbered if taken). The name must be free among the owner's bots (409 `bot_name_taken`
 * with `error.nameConflicts` and a suggestion) and the bot cap applies (409 `bot_limit_reached`).
 */
export const DuplicateBotRequestSchema = z.object({ name: BotNameSchema.optional() });
export type DuplicateBotRequest = z.infer<typeof DuplicateBotRequestSchema>;

/**
 * What was copied. Copied: profile, instructions, model and tier settings, budgets, tool rules, connector access,
 * skills (each as version 1), routines, webhooks (new address and secret), board and connector triggers, suggestion
 * rules, notification, self-check, review and reflection settings. Routines and triggers start paused; a copied
 * webhook gets a new secret that is never shown — rotate it (POST /webhooks/:id/rotate) to get one. Not copied:
 * memory, history, files, runs, Slack, vault access, browser site rules, ask entries, groups, substitutes.
 */
export const DuplicateBotResponseSchema = z.object({
  bot: BotSchema,
  sourceBotId: IdSchema,
  copied: z.object({
    skills: z.number().int(),
    routines: z.number().int(),
    webhooks: z.number().int(),
    boardTriggers: z.number().int(),
    connectorTriggers: z.number().int(),
    toolRules: z.number().int(),
    connectors: z.number().int(),
    suggestionRules: z.number().int(),
  }),
});
export type DuplicateBotResponse = z.infer<typeof DuplicateBotResponseSchema>;

/**
 * GET /bots/instruction-template?area=…&label=… (B-02, M8 step B) — a suggested Swedish instruction built from the
 * area and label by a fixed template (no model call). Plain text the person edits before saving.
 */
export const InstructionTemplateQuerySchema = z.object({
  area: z.string().trim().max(300).optional(),
  label: z.string().trim().max(60).optional(),
  /** The bot's name, if chosen (used in the first line). */
  name: z.string().trim().max(30).optional(),
});
export type InstructionTemplateQuery = z.infer<typeof InstructionTemplateQuerySchema>;
export const InstructionTemplateResponseSchema = z.object({ instructions: z.string() });
export type InstructionTemplateResponse = z.infer<typeof InstructionTemplateResponseSchema>;

/** DELETE /bots/:id — the bot's exact name is required as confirmation. */
export const DeleteBotRequestSchema = z.object({ confirmName: z.string() });
export type DeleteBotRequest = z.infer<typeof DeleteBotRequestSchema>;

/**
 * GET /bots/:id — owner gets `bot`, others get `publicBot`.
 * Also the response of POST /bots, PATCH /bots/:id, archive/unarchive and
 * POST /bots/:id/read (marks the thread read up to now, so unreadCount is 0).
 */
export const BotResponseSchema = z.object({ bot: BotSchema });
export type BotResponse = z.infer<typeof BotResponseSchema>;
export const BotPublicResponseSchema = z.object({ publicBot: BotPublicSchema });
export type BotPublicResponse = z.infer<typeof BotPublicResponseSchema>;

/** GET /bots */
export const BotsResponseSchema = z.object({ bots: z.array(BotSchema) });
export type BotsResponse = z.infer<typeof BotsResponseSchema>;

/** GET /bots/colleagues */
export const ColleagueBotsResponseSchema = z.object({ bots: z.array(BotPublicSchema) });
export type ColleagueBotsResponse = z.infer<typeof ColleagueBotsResponseSchema>;
