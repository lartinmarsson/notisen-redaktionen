import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";
import { RoutineScheduleSchema, TimeOfDaySchema } from "./automation.js";
import { ProactiveSkipReasonSchema } from "./proactive.js";

// =====================================================================================================
// Milestone 6 step A: self-improvement (L-02, L-04 – L-08)
// =====================================================================================================

// ------------------------------------------------------------------ the independent review (L-02)

/**
 * GET /review/settings, PUT /review/settings — the person's own review model, and the admin's default
 * (Settings.defaultReviewModelId). A run's review uses the person's model, else the default, and only one from
 * another provider than the model that wrote the answer; with none, the run is delivered "not_available".
 */
export const ReviewSettingsSchema = z.object({
  reviewModelId: IdSchema.nullable(),
  reviewModelName: z.string().nullable(),
  reviewProviderName: z.string().nullable(),
  defaultReviewModelId: IdSchema.nullable(),
  defaultReviewModelName: z.string().nullable(),
  defaultReviewProviderName: z.string().nullable(),
});
export type ReviewSettings = z.infer<typeof ReviewSettingsSchema>;
/** null = use the admin's default. The model must exist and be enabled (400 otherwise). */
export const UpdateReviewSettingsRequestSchema = z.object({ reviewModelId: IdSchema.nullable() });
export type UpdateReviewSettingsRequest = z.infer<typeof UpdateReviewSettingsRequestSchema>;
export const ReviewSettingsResponseSchema = z.object({ settings: ReviewSettingsSchema });
export type ReviewSettingsResponse = z.infer<typeof ReviewSettingsResponseSchema>;

// ------------------------------------------------------------------ the weekly reflection (L-04)

export const DEFAULT_REFLECTION_DAY = 5;
export const DEFAULT_REFLECTION_TIME = "15:00";
/** Most proposals one reflection may make. */
export const MAX_PROPOSALS_PER_REFLECTION = 5;
/** A proposal like one dismissed this many days back is not made again. */
export const PROPOSAL_REPEAT_BLOCK_DAYS = 28;

/** GET /bots/:id/reflection, PATCH (owner only). Off by default; Europe/Stockholm. */
export const ReflectionSettingsSchema = z.object({
  botId: IdSchema,
  enabled: z.boolean(),
  /** ISO weekday 1 (Monday) – 7 (Sunday). Default 5 (Friday). */
  day: z.number().int().min(1).max(7),
  /** Default "15:00". */
  time: TimeOfDaySchema,
  /** Swedish, e.g. "Varje fredag kl. 15:00". */
  description: z.string(),
  /** null while off. */
  nextReflectionAt: TimestampSchema.nullable(),
  lastReflectionAt: TimestampSchema.nullable(),
});
export type ReflectionSettings = z.infer<typeof ReflectionSettingsSchema>;

export const UpdateReflectionSettingsRequestSchema = z.object({
  enabled: z.boolean().optional(),
  day: z.number().int().min(1).max(7).optional(),
  time: TimeOfDaySchema.optional(),
});
export type UpdateReflectionSettingsRequest = z.infer<typeof UpdateReflectionSettingsRequestSchema>;
export const ReflectionSettingsResponseSchema = z.object({ settings: ReflectionSettingsSchema });
export type ReflectionSettingsResponse = z.infer<typeof ReflectionSettingsResponseSchema>;

/**
 * running: the bot is going through its week; done; failed; stopped (by the owner, the budget, the emergency
 * stop); empty: nothing to go through this week — no model call, only this line; skipped: could not start
 * (`skipReason`).
 */
export const ReflectionStatusSchema = z.enum(["running", "done", "failed", "stopped", "empty", "skipped"]);
export type ReflectionStatus = z.infer<typeof ReflectionStatusSchema>;

export const ReflectionSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  status: ReflectionStatusSchema,
  skipReason: ProactiveSkipReasonSchema.nullable(),
  /** Started with "Kör nu". */
  manual: z.boolean(),
  /** The reflection's run (trigger "reflection", in a hidden thread); null for empty and skipped. */
  runId: IdSchema.nullable(),
  /** The week gone through. */
  periodStart: TimestampSchema,
  periodEnd: TimestampSchema,
  /** Swedish: the short summary also posted in the bot's thread (empty: why there was nothing). */
  summary: z.string().nullable(),
  proposalCount: z.number().int(),
  costUsd: z.number(),
  createdAt: TimestampSchema,
  endedAt: TimestampSchema.nullable(),
});
export type Reflection = z.infer<typeof ReflectionSchema>;

/** GET /bots/:id/reflections?limit= — newest first. */
export const ReflectionsQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
export type ReflectionsQuery = z.infer<typeof ReflectionsQuerySchema>;
export const ReflectionsResponseSchema = z.object({ reflections: z.array(ReflectionSchema) });
export type ReflectionsResponse = z.infer<typeof ReflectionsResponseSchema>;
/** POST /bots/:id/reflection/run ("Kör nu"): 202 { reflection } (running, empty or skipped). */
export const ReflectionResponseSchema = z.object({ reflection: ReflectionSchema });
export type ReflectionResponse = z.infer<typeof ReflectionResponseSchema>;

// ------------------------------------------------------------------ improvement proposals (L-05, L-06, L-08)

/**
 * routine: a new routine; skill: a new or changed skill; instruction: the bot's instruction changed;
 * missing_tool: a tool or app that would have helped (changes nothing: accepting records the wish).
 */
export const ImprovementKindSchema = z.enum(["routine", "skill", "instruction", "missing_tool"]);
export type ImprovementKind = z.infer<typeof ImprovementKindSchema>;

const Text = (max: number) => z.string().trim().min(1).max(max);

/**
 * The exact change, per kind. Strict: a key outside these (a tool, a rule, a permission, a budget, a model, a
 * tier, askTools, a delivery) is a 400 — L-08 is enforced by the shape, in the hub, also for the owner's edit.
 */
export const RoutineChangeSchema = z
  .object({ kind: z.literal("routine"), name: Text(100), task: Text(4000), schedule: RoutineScheduleSchema })
  .strict();
/** skillId null = a new skill; otherwise a change to that skill of the same bot (the full new content). */
export const SkillChangeSchema = z
  .object({
    kind: z.literal("skill"),
    skillId: IdSchema.nullable(),
    name: Text(100),
    description: Text(300),
    steps: z.array(Text(2000)).min(1).max(30),
    requirements: z.array(Text(1000)).max(20),
  })
  .strict();
/** The full instruction after the change (the card always shows the full before, in `before`). */
export const InstructionChangeSchema = z.object({ kind: z.literal("instruction"), after: z.string().trim().min(1).max(20000) }).strict();
export const MissingToolChangeSchema = z.object({ kind: z.literal("missing_tool"), tool: Text(200), why: Text(2000) }).strict();
export const ImprovementChangeSchema = z.discriminatedUnion("kind", [
  RoutineChangeSchema,
  SkillChangeSchema,
  InstructionChangeSchema,
  MissingToolChangeSchema,
]);
export type ImprovementChange = z.infer<typeof ImprovementChangeSchema>;

/** What the change replaces, captured when the proposal was made. */
export const ImprovementBeforeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("instruction"), instructions: z.string().nullable(), version: z.number().int() }),
  z.object({
    kind: z.literal("skill"),
    version: z.number().int(),
    name: z.string(),
    description: z.string(),
    steps: z.array(z.string()),
    requirements: z.array(z.string()),
  }),
]);
export type ImprovementBefore = z.infer<typeof ImprovementBeforeSchema>;

/** What accepting did (kept so it can be undone). */
export const ImprovementAppliedSchema = z.object({
  routineId: IdSchema.nullable(),
  skillId: IdSchema.nullable(),
  /** The skill was created by the proposal (undo removes it). */
  skillCreated: z.boolean(),
  skillVersion: z.number().int().nullable(),
  previousSkillVersion: z.number().int().nullable(),
  instructionsVersion: z.number().int().nullable(),
  previousInstructionsVersion: z.number().int().nullable(),
  toolWishId: IdSchema.nullable(),
  at: TimestampSchema,
});
export type ImprovementApplied = z.infer<typeof ImprovementAppliedSchema>;

/** open; snoozed ("Senare", back at snoozedUntil); accepted (applied); dismissed; undone (accepted, then undone). */
export const ImprovementStatusSchema = z.enum(["open", "snoozed", "accepted", "dismissed", "undone"]);
export type ImprovementStatus = z.infer<typeof ImprovementStatusSchema>;

export const ImprovementProposalSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  botName: z.string(),
  reflectionId: IdSchema.nullable(),
  kind: ImprovementKindSchema,
  title: z.string(),
  /** Swedish: why, pointing at what happened during the week. */
  reason: z.string(),
  /** The runs the reason points at (only runs of this bot). */
  runIds: z.array(IdSchema),
  /** The change as proposed; once accepted, as applied (the owner's edit, if any). */
  change: ImprovementChangeSchema,
  /** The owner edited the change before accepting. */
  edited: z.boolean(),
  /** instruction: the full instruction before; skill (a change): the skill's content before. null otherwise. */
  before: ImprovementBeforeSchema.nullable(),
  /**
   * The week's material contains outside content (answers and errors from runs that read web pages, mail, files),
   * so every proposal carries this warning, shown before the owner accepts (G-07).
   */
  fromOutsideContent: z.boolean(),
  /** Swedish warning text when fromOutsideContent. */
  outsideContentNote: z.string().nullable(),
  status: ImprovementStatusSchema,
  snoozedUntil: TimestampSchema.nullable(),
  /** The owner's reason for dismissing; the next reflection sees it. */
  dismissReason: z.string().nullable(),
  decidedAt: TimestampSchema.nullable(),
  applied: ImprovementAppliedSchema.nullable(),
  undoneAt: TimestampSchema.nullable(),
  /** accepted and nothing changed since: POST /improvements/:id/undo works. */
  canUndo: z.boolean(),
  /** Swedish: why undo is not possible (changed again since, deleted, …); null when it is, or not accepted. */
  undoProblem: z.string().nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ImprovementProposal = z.infer<typeof ImprovementProposalSchema>;

/** GET /bots/:id/improvements?status=&limit= — newest first. */
export const ImprovementsQuerySchema = z.object({
  status: ImprovementStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ImprovementsQuery = z.infer<typeof ImprovementsQuerySchema>;
export const ImprovementsResponseSchema = z.object({ proposals: z.array(ImprovementProposalSchema) });
export type ImprovementsResponse = z.infer<typeof ImprovementsResponseSchema>;
export const ImprovementResponseSchema = z.object({ proposal: ImprovementProposalSchema });
export type ImprovementResponse = z.infer<typeof ImprovementResponseSchema>;

/**
 * POST /improvements/:id/accept — optionally edited: `change` of the same kind (a skill change keeps its skillId).
 * 409 when the thing has changed since the proposal (the instruction, the skill's version) or it is decided.
 */
export const AcceptImprovementRequestSchema = z.object({ change: ImprovementChangeSchema.optional() });
export type AcceptImprovementRequest = z.infer<typeof AcceptImprovementRequestSchema>;
/** POST /improvements/:id/dismiss */
export const DismissImprovementRequestSchema = z.object({ reason: z.string().trim().max(1000).nullable().optional() });
export type DismissImprovementRequest = z.infer<typeof DismissImprovementRequestSchema>;
/** POST /improvements/:id/snooze ("Senare") — default the owner's next working morning. */
export const SnoozeImprovementRequestSchema = z.object({ until: TimestampSchema.optional() });
export type SnoozeImprovementRequest = z.infer<typeof SnoozeImprovementRequestSchema>;
/** POST /improvements/:id/undo — 409 code "undo_conflict" when the thing was changed again since. */

// ------------------------------------------------------------------ the instruction's versions (L-06)

/** created: the first; updated: by the owner; restored: an old version made current; proposal / undo: by a proposal. */
export const InstructionChangeKindSchema = z.enum(["created", "updated", "restored", "proposal", "undo"]);
export type InstructionChangeKind = z.infer<typeof InstructionChangeKindSchema>;

export const InstructionVersionSchema = z.object({
  version: z.number().int(),
  instructions: z.string().nullable(),
  change: InstructionChangeKindSchema,
  /** restored / undo: the version made current again. */
  restoredFrom: z.number().int().nullable(),
  /** proposal / undo: the proposal. */
  proposalId: IdSchema.nullable(),
  /** Who made the change (the owner; "system" for the version recorded before versions existed). */
  authorType: z.enum(["user", "system"]),
  authorName: z.string().nullable(),
  createdAt: TimestampSchema,
});
export type InstructionVersion = z.infer<typeof InstructionVersionSchema>;
/** GET /bots/:id/instructions/versions — newest first (owner only). */
export const InstructionVersionsResponseSchema = z.object({ versions: z.array(InstructionVersionSchema) });
export type InstructionVersionsResponse = z.infer<typeof InstructionVersionsResponseSchema>;
/** POST /bots/:id/instructions/restore — makes that version current as a new version; 200 BotResponse. */
export const RestoreInstructionsRequestSchema = z.object({ version: z.number().int().min(1) });
export type RestoreInstructionsRequest = z.infer<typeof RestoreInstructionsRequestSchema>;

// ------------------------------------------------------------------ missing tools (L-05 kind 4)

/** open: waiting for an admin; done: an admin handled it; withdrawn: the proposal was undone. */
export const ToolWishStatusSchema = z.enum(["open", "done", "withdrawn"]);
export const ToolWishSchema = z.object({
  id: IdSchema,
  proposalId: IdSchema,
  botId: IdSchema,
  botName: z.string(),
  ownerId: IdSchema,
  ownerName: z.string(),
  tool: z.string(),
  why: z.string(),
  status: ToolWishStatusSchema,
  createdAt: TimestampSchema,
  closedAt: TimestampSchema.nullable(),
});
export type ToolWish = z.infer<typeof ToolWishSchema>;
/** GET /admin/tool-wishes (admins) — newest first; POST /admin/tool-wishes/:id/done. */
export const ToolWishesResponseSchema = z.object({ wishes: z.array(ToolWishSchema) });
export type ToolWishesResponse = z.infer<typeof ToolWishesResponseSchema>;
export const ToolWishResponseSchema = z.object({ wish: ToolWishSchema });
export type ToolWishResponse = z.infer<typeof ToolWishResponseSchema>;

// ------------------------------------------------------------------ metrics (L-07)

/** GET /bots/:id/metrics?days=7|30|90 (default 30). Owner only. */
export const MetricsQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .refine((d) => d === 7 || d === 30 || d === 90, "days ska vara 7, 30 eller 90")
    .default(30),
});
export type MetricsQuery = z.infer<typeof MetricsQuerySchema>;

export const MetricFiguresSchema = z.object({
  /** Suggestions made in the period and decided: accepted (or made into a routine) / decided. null when none decided. */
  suggestions: z.object({ accepted: z.number().int(), decided: z.number().int(), share: z.number().nullable() }),
  /**
   * Runs without correction / counted runs (see the hub README): counted = the bot's tasks (not scans, reflections,
   * briefs or group routing) created in the period that completed or were stopped by the owner. Without
   * correction = completed with no thumbs down, no self-check correction and no independent-review remarks.
   */
  runs: z.object({
    withoutCorrection: z.number().int(),
    /** Separate operational counts. These may overlap, including in history predating mandate checks. */
    failed: z.number().int().nonnegative().optional(),
    withRefusal: z.number().int().nonnegative().optional(),
    counted: z.number().int(),
    share: z.number().nullable(),
    thumbsDown: z.number().int(),
    selfCheckCorrected: z.number().int(),
    reviewRemarks: z.number().int(),
    stoppedByOwner: z.number().int(),
  }),
  /** Every run of the bot created in the period (any kind): total cost / runs. */
  cost: z.object({ totalUsd: z.number(), runs: z.number().int(), perRunUsd: z.number().nullable() }),
});
export type MetricFigures = z.infer<typeof MetricFiguresSchema>;

export const BotMetricsSchema = MetricFiguresSchema.extend({
  performance: z.object({
    completed: z.number().int().positive(),
    medianMs: z.number().nonnegative(),
    p90Ms: z.number().nonnegative(),
    totalMs: z.number().nonnegative(),
    approvalMs: z.number().nonnegative(),
    approvals: z.number().int().nonnegative(),
    tokensIn: z.number().nonnegative(),
    tokensOut: z.number().nonnegative(),
  }).optional(),
  botId: IdSchema,
  days: z.number().int(),
  from: TimestampSchema,
  until: TimestampSchema,
  /** The same figures per Stockholm week (Monday start), oldest first; the first and last may be partial. */
  weeks: z.array(MetricFiguresSchema.extend({ weekStart: z.string(), from: TimestampSchema, until: TimestampSchema })),
});
export type BotMetrics = z.infer<typeof BotMetricsSchema>;
export const BotMetricsResponseSchema = z.object({ metrics: BotMetricsSchema });
export type BotMetricsResponse = z.infer<typeof BotMetricsResponseSchema>;
