import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";
import { AutomationRunStatusSchema } from "./automation.js";

// ------------------------------------------------------------------ everything automatic (M5 step C)

/**
 * routine: a routine (R-01); webhook: a webhook trigger (R-06); board_trigger: a board trigger (R-08);
 * scan: a bot's scan (P-01), one per bot; brief: the person's morning brief (P-08), one per person;
 * connector_trigger (M7 step C): new mail or a new file through a connector (R-08), polled on a schedule.
 */
export const AutomationKindSchema = z.enum(["routine", "webhook", "board_trigger", "scan", "brief", "connector_trigger"]);
export type AutomationKind = z.infer<typeof AutomationKindSchema>;

/**
 * active: runs (scheduled) or listens (event-started); paused: paused by the owner, after three failures in a
 * row (routines), or until the next day because the proactive budget ran out (scans); off: a scan or brief
 * that is turned off.
 */
export const AutomationStateSchema = z.enum(["active", "paused", "off"]);
export type AutomationState = z.infer<typeof AutomationStateSchema>;

/**
 * owner: paused by the owner; failures: three failed runs in a row (routines; connector triggers: polls or runs);
 * budget: the bot's proactive budget (scans); not_pollable (M7 step C): a connector trigger whose tool can no longer be polled.
 */
export const AutomationPausedReasonSchema = z.enum(["owner", "failures", "budget", "not_pollable"]);
export type AutomationPausedReason = z.infer<typeof AutomationPausedReasonSchema>;

/**
 * Why it needs a look: paused_after_failures (a routine paused after three failed runs in a row; a connector
 * trigger after three failed polls or runs) and paused_not_pollable (M7 step C: a connector trigger whose tool
 * can no longer be polled) come before last_run_failed (the latest run, skipped ones not counted, failed).
 * null = nothing to look at.
 */
export const AutomationAttentionSchema = z.enum(["paused_after_failures", "last_run_failed", "paused_not_pollable"]);
export type AutomationAttention = z.infer<typeof AutomationAttentionSchema>;

/** Most run times listed per item in the window; `runTimesCapped` says there were more. */
export const AUTOMATION_RUN_TIMES_MAX = 100;

export const AutomationItemSchema = z.object({
  kind: AutomationKindSchema,
  /** The routine's, webhook's or board trigger's id; a scan: the bot's id; the brief: the person's id. */
  id: IdSchema,
  /** The bot it belongs to; the brief: the person's main bot (null without one). */
  botId: IdSchema.nullable(),
  botName: z.string().nullable(),
  /** The item's name; a scan: "Genomsökning"; the brief: "Morgonbrief". */
  name: z.string(),
  /** The owner's own group (routines, webhooks, board triggers); null = none, always null for scan and brief. */
  group: z.string().nullable(),
  /** True when it runs on a schedule (routine, scan, brief); false when an event starts it (webhook, board trigger). */
  scheduled: z.boolean(),
  /**
   * Swedish: the schedule ("Varje fredag kl. 15:00", "Vardagar kl. 07:00"), or what starts it ("När en
   * händelse kommer till webhooken", "När ett nytt inlägg på anslagstavlan matchar").
   */
  description: z.string(),
  state: AutomationStateSchema,
  /** Set when state is paused. */
  pausedReason: AutomationPausedReasonSchema.nullable(),
  attention: AutomationAttentionSchema.nullable(),
  /**
   * The latest run (skipped ones not counted): when it started (or was created, if it never started), its
   * outcome, and the run (null when none was made). The brief: completed when written, running while writing.
   */
  lastRun: z
    .object({
      at: TimestampSchema,
      outcome: AutomationRunStatusSchema,
      runId: IdSchema.nullable(),
    })
    .nullable(),
  /** The next scheduled run; null while paused or off, and always for event-started items. */
  nextRunAt: TimestampSchema.nullable(),
  /**
   * Scheduled runs from now to the end of the window (`days` × 24 h), earliest first, at most
   * AUTOMATION_RUN_TIMES_MAX. Empty while paused or off, and always for event-started items.
   */
  runTimes: z.array(TimestampSchema),
  runTimesCapped: z.boolean(),
});
export type AutomationItem = z.infer<typeof AutomationItemSchema>;

/** GET /automations?days=7 — `days` 1–14 (default 7). Owner only: your own bots (not archived) and your brief. */
export const AutomationsQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(14).default(7) });
export type AutomationsQuery = z.infer<typeof AutomationsQuerySchema>;

/** The brief first, then per bot (oldest bot first): its scan, routines, webhooks, board triggers, each by name. */
export const AutomationsResponseSchema = z.object({
  from: TimestampSchema,
  until: TimestampSchema,
  items: z.array(AutomationItemSchema),
});
export type AutomationsResponse = z.infer<typeof AutomationsResponseSchema>;
