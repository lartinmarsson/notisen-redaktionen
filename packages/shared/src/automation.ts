import { z } from "zod";
import { GroupNameSchema, IdSchema, JsonObjectSchema, TimestampSchema } from "./common.js";
import { ModelTierSchema } from "./bots.js";

// ------------------------------------------------------------------ routines (R-01–R-05)

/** "HH:MM", 24-hour clock, Swedish time (Europe/Stockholm). */
export const TimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Tiden ska skrivas som HH:MM");

/** Shortest interval between two runs of a routine. */
export const ROUTINE_MIN_INTERVAL_MINUTES = 1;
/** Most routines per bot. */
export const ROUTINE_MAX_PER_BOT = 50;

/**
 * When a routine runs, always in Europe/Stockholm (summer and winter time handled):
 * - weekly: on the given ISO weekdays (1 = Monday … 7 = Sunday; every day = all seven) at the given times;
 * - monthly: on the given day of every month at the given times (a day the month lacks = its last day);
 * - interval: every N whole minutes, counted from when the routine was saved or resumed.
 */
export const RoutineScheduleSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("weekly"),
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    times: z.array(TimeOfDaySchema).min(1).max(24),
  }),
  z.object({
    kind: z.literal("monthly"),
    day: z.number().int().min(1).max(31),
    times: z.array(TimeOfDaySchema).min(1).max(24),
  }),
  z.object({
    kind: z.literal("interval"),
    minutes: z
      .number()
      .int()
      .min(ROUTINE_MIN_INTERVAL_MINUTES, "Kortaste intervallet är en minut")
      .max(7 * 24 * 60),
  }),
]);
export type RoutineSchedule = z.infer<typeof RoutineScheduleSchema>;

/** Identical interval wording in draft previews, approval cards and saved schedules. */
export function describeRoutineInterval(minutes: number): string {
  if (minutes === 1) return "Varje minut";
  if (minutes === 2) return "Varannan minut";
  if (minutes === 15) return "Varje kvart";
  if (minutes % 60 === 0) return minutes === 60 ? "Varje timme" : `Var ${minutes / 60}:e timme`;
  return `Var ${minutes}:e minut`;
}

/**
 * M6 step B (X-08): a Slack channel id ("C0123ABCD", "G…" for a private channel) of a channel the bot's Slack app
 * is a member of. The bot must have a Slack connection (400 otherwise). A channel the bot has been removed from
 * makes the delivery fail with a Swedish reason.
 */
export const SlackChannelIdSchema = z
  .string()
  .trim()
  .regex(/^[CG][A-Z0-9]{2,30}$/, "Ett Slack-kanal-id ser ut som C0123ABCD");

/**
 * Where the result goes (R-03): the bot's thread (the answer is there anyway), the board (a post
 * by the bot), or e-mail to the bot's owner. Mail to anyone else goes through send_email and its rules.
 */
export const RoutineDeliverySchema = z.enum([
  "thread",
  /** Private background monitors. Only matching results are shown in the owner's thread. */
  "decision",
  "updates",
  "board",
  "email",
  /** M6 step B (X-08): posted by the bot in a Slack channel (slackChannelId); the answer is in the thread too. */
  "slack",
]);
export type RoutineDelivery = z.infer<typeof RoutineDeliverySchema>;

export const RoutineStatusSchema = z.enum(["active", "paused"]);
export type RoutineStatus = z.infer<typeof RoutineStatusSchema>;

/** owner: paused by the owner. failures: three failed runs in a row (R-05). */
export const RoutinePausedReasonSchema = z.enum(["owner", "failures"]);
export type RoutinePausedReason = z.infer<typeof RoutinePausedReasonSchema>;

export const RoutineSchema = z.object({
  reportMandate: z.literal(true).optional(),
  reportReview: z.literal(true).optional(),
  id: IdSchema,
  botId: IdSchema,
  /** Owner-facing description only. Grant creation is never accepted from a routine payload. */
  newsMandate: z.object({
    sourceBotId: IdSchema,
    targetBotId: IdSchema,
    category: z.enum(["sverige", "varlden"]),
    allowFollowups: z.boolean(),
  }).optional(),
  name: z.string(),
  /** What the bot does each time: the owner's own text (trusted). */
  task: z.string(),
  /** The plain text the routine was created from (null when created from fields only). */
  sourceText: z.string().nullable(),
  schedule: RoutineScheduleSchema,
  /** Swedish, e.g. "Varje fredag kl. 15:00". */
  description: z.string(),
  /** The routine's tier (B-05); null = Standard. A set tier or model locks the routine (B-08). */
  tier: ModelTierSchema.nullable(),
  modelId: IdSchema.nullable(),
  delivery: RoutineDeliverySchema,
  /** delivery "slack": the channel; null otherwise. */
  slackChannelId: z.string().nullable(),
  status: RoutineStatusSchema,
  pausedReason: RoutinePausedReasonSchema.nullable(),
  /** Failed runs in a row; three pause the routine. */
  consecutiveFailures: z.number().int(),
  /** Next scheduled run; null while paused. */
  nextRunAt: TimestampSchema.nullable(),
  /** The next three runs (empty while paused). */
  nextRuns: z.array(TimestampSchema),
  lastRunAt: TimestampSchema.nullable(),
  /** True when the bot proposed it (propose_routine) and the owner confirmed. */
  proposedByBot: z.boolean(),
  /** The bot's skill each run uses (R-10); a deleted or disabled skill makes the run fail. */
  skillId: IdSchema.nullable(),
  /** The owner's own group (GroupNameSchema); null = none. */
  group: z.string().nullable(),
  /** M6 (L-02): every run of an important routine gets the independent review. */
  important: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Routine = z.infer<typeof RoutineSchema>;

/** What the hub made of a plain-text routine; the owner confirms or edits it before saving. */
export const RoutineProposalSchema = z.object({
  name: z.string(),
  task: z.string(),
  schedule: RoutineScheduleSchema,
  description: z.string(),
  nextRuns: z.array(TimestampSchema),
  /** parser: the hub's own Swedish parser. model: the parser failed and the bot's Lätt model read it. */
  source: z.enum(["parser", "model"]),
});
export type RoutineProposal = z.infer<typeof RoutineProposalSchema>;

/**
 * POST /bots/:id/routines/parse — e.g. "varje fredag 15.00: sammanställ veckans annonsintäkter".
 * 200 { proposal }; 422 code "routine_unparseable" with a Swedish explanation and examples.
 * Nothing is saved.
 */
export const ParseRoutineRequestSchema = z.object({ text: z.string().trim().min(1).max(4000) });
export type ParseRoutineRequest = z.infer<typeof ParseRoutineRequestSchema>;
export const ParseRoutineResponseSchema = z.object({ proposal: RoutineProposalSchema });
export type ParseRoutineResponse = z.infer<typeof ParseRoutineResponseSchema>;

/**
 * POST /bots/:id/routines/preview — what a schedule means before it is saved: the Swedish description and the
 * next five run times (an interval counts from now, as it would if saved now). The schedule is validated exactly
 * as on create (400 validation_error with a Swedish message, e.g. an interval under one minute). Nothing is saved.
 */
export const PreviewRoutineRequestSchema = z.object({ schedule: RoutineScheduleSchema });
export type PreviewRoutineRequest = z.infer<typeof PreviewRoutineRequestSchema>;
export const PreviewRoutineResponseSchema = z.object({
  /** Normalised (times sorted, duplicates removed), as it would be stored. */
  schedule: RoutineScheduleSchema,
  description: z.string(),
  nextRuns: z.array(TimestampSchema),
});
export type PreviewRoutineResponse = z.infer<typeof PreviewRoutineResponseSchema>;

/** POST /bots/:id/routines — 201 { routine }; 409 code "routine_limit" past 50 per bot. */
export const CreateRoutineRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  task: z.string().trim().min(1).max(4000),
  schedule: RoutineScheduleSchema,
  sourceText: z.string().max(4000).nullable().optional(),
  tier: ModelTierSchema.nullable().optional(),
  modelId: IdSchema.nullable().optional(),
  delivery: RoutineDeliverySchema.optional(),
  /** Required with delivery "slack" (SlackChannelIdSchema); ignored otherwise. */
  slackChannelId: SlackChannelIdSchema.nullable().optional(),
  /** Made from a suggestion ("Gör till rutin", P-05): the suggestion is marked as made into a routine. */
  suggestionId: IdSchema.optional(),
  /** One of the same bot's skills, attached to every run (null: none). */
  skillId: IdSchema.nullable().optional(),
  /** The owner's own group; null or "" = none. */
  group: GroupNameSchema.optional(),
  /** M6 (L-02): runs get the independent review. Default false. */
  important: z.boolean().optional(),
});
export type CreateRoutineRequest = z.infer<typeof CreateRoutineRequestSchema>;

/** PATCH /routines/:id — any field; a new schedule recomputes nextRunAt. */
export const UpdateRoutineRequestSchema = CreateRoutineRequestSchema.partial().extend({
  revokeNewsMandate: z.literal(true).optional(),
  revokeReportMandate: z.literal(true).optional(),
});
export type UpdateRoutineRequest = z.infer<typeof UpdateRoutineRequestSchema>;

/** GET /routines/:id, PATCH, POST /routines/:id/pause, /resume (resume also clears the failure count). */
export const RoutineResponseSchema = z.object({ routine: RoutineSchema });
export type RoutineResponse = z.infer<typeof RoutineResponseSchema>;
/** GET /bots/:id/routines — newest first. */
export const RoutinesResponseSchema = z.object({ routines: z.array(RoutineSchema) });
export type RoutinesResponse = z.infer<typeof RoutinesResponseSchema>;

// ------------------------------------------------------------------ follow-ups (schedule_followup)

/** Most pending follow-ups per bot. */
export const FOLLOWUP_MAX_PER_BOT = 20;
/** A follow-up is at least this far ahead … */
export const FOLLOWUP_MIN_MINUTES = 5;
/** … and at most this far. */
export const FOLLOWUP_MAX_DAYS = 180;

/**
 * A follow-up the bot booked for itself (schedule_followup): one run in its own thread at `dueAt`.
 * Only pending ones are listed; once it has started it is gone from the list.
 */
export const FollowupSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  name: z.string(),
  /** What the bot is to do then, in its own words. */
  task: z.string(),
  dueAt: TimestampSchema,
  createdAt: TimestampSchema,
});
export type Followup = z.infer<typeof FollowupSchema>;
/** GET /bots/:id/followups — the pending ones, earliest first. DELETE /followups/:id removes one (owner). */
export const FollowupsResponseSchema = z.object({ followups: z.array(FollowupSchema) });
export type FollowupsResponse = z.infer<typeof FollowupsResponseSchema>;

/**
 * One run of a routine or one webhook event (history, R-04):
 * queued: waiting for the bot's thread; running: working; waiting: parked on an approval card;
 * completed / failed / stopped: the run ended; skipped: never started (see skipReason).
 */
export const AutomationRunStatusSchema = z.enum(["queued", "running", "waiting", "completed", "failed", "stopped", "skipped"]);
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;

/**
 * previous_active: the previous run was still running or waiting; missed: the hub was down more
 * than an hour past the time; bot_paused / bot_archived / emergency_stop / budget / no_model: the
 * bot could not work; cancelled: the queued run was given up (the bot was archived or lost its model).
 */
export const AutomationSkipReasonSchema = z.enum([
  "previous_active",
  "missed",
  "bot_paused",
  "bot_archived",
  "emergency_stop",
  "budget",
  "no_model",
  /** M7: the bot's owner is deactivated. */
  "owner_inactive",
  "cancelled",
  /** Board triggers: the post came from this trigger's own chain (a run it started posted it), so it would loop (R-08). */
  "loop",
  /** M7 step C, connector triggers: more new items than 20 in one poll or 100 a day (also the loop guard's rate cap). */
  "over_limit",
  /** A scheduled routine run that waited in the bot's queue (behind an open card or a long task) past the catch-up window. */
  "stale",
]);
export type AutomationSkipReason = z.infer<typeof AutomationSkipReasonSchema>;

/** schedule: on time; catch_up: one late run after downtime; manual: "Kör nu"; slack: a channel event. */
export const RoutineRunTriggerSchema = z.enum(["schedule", "catch_up", "manual", "slack"]);
export type RoutineRunTrigger = z.infer<typeof RoutineRunTriggerSchema>;

/** The self-check's outcome on a task (L-01, B-06). */
export const SelfCheckStatusSchema = z.enum(["passed", "corrected", "error"]);
export type SelfCheckStatus = z.infer<typeof SelfCheckStatusSchema>;

export const RoutineRunSchema = z.object({
  id: IdSchema,
  routineId: IdSchema,
  botId: IdSchema,
  trigger: RoutineRunTriggerSchema,
  status: AutomationRunStatusSchema,
  skipReason: AutomationSkipReasonSchema.nullable(),
  /** The time it was due (manual: when asked, slack: channel event time). */
  scheduledFor: TimestampSchema,
  /** The task (GET /runs/:id); null when skipped. */
  runId: IdSchema.nullable(),
  costUsd: z.number(),
  /** The start of the delivered answer (at most 500 characters). */
  result: z.string().nullable(),
  error: z.string().nullable(),
  /** Where the result went; null until delivered. */
  deliveredTo: RoutineDeliverySchema.nullable(),
  /** delivery "board": the post. */
  boardPostId: IdSchema.nullable(),
  /** Swedish note when delivery failed. */
  deliveryError: z.string().nullable(),
  /** The self-check's outcome, if one ran. */
  checkStatus: SelfCheckStatusSchema.nullable(),
  createdAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  endedAt: TimestampSchema.nullable(),
});
export type RoutineRun = z.infer<typeof RoutineRunSchema>;

/** GET /routines/:id/runs?limit= — newest first. */
export const RoutineRunsQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) });
export const RoutineRunsResponseSchema = z.object({ runs: z.array(RoutineRunSchema) });
export type RoutineRunsResponse = z.infer<typeof RoutineRunsResponseSchema>;
/** POST /routines/:id/run — 202 { run } (status queued, or skipped with skipReason). */
export const RoutineRunResponseSchema = z.object({ run: RoutineRunSchema });
export type RoutineRunResponse = z.infer<typeof RoutineRunResponseSchema>;

// ------------------------------------------------------------------ webhook triggers (R-06, R-07)

export const WebhookSchema = z.object({
  id: IdSchema,
  /** Managed Notisen Relay subscription. Only set by the server. */
  relayInbox: z.boolean().optional(),
  botId: IdSchema,
  name: z.string(),
  /** What the bot does with each event: the owner's text. The event data is untrusted (G-07). */
  task: z.string(),
  /** Where the sender POSTs (see the hub README for how to sign). */
  url: z.string(),
  paused: z.boolean(),
  /** Events accepted per hour; more get 429. */
  maxPerHour: z.number().int(),
  lastEventAt: TimestampSchema.nullable(),
  /** When the secret was created or last rotated. */
  secretCreatedAt: TimestampSchema,
  /** The bot's skill each event's run uses (R-10); a deleted or disabled skill makes the run fail. */
  skillId: IdSchema.nullable(),
  /** The owner's own group (GroupNameSchema); null = none. */
  group: z.string().nullable(),
  /** M6 step B (X-08): each event's answer is also posted in this Slack channel; null = only the bot's thread. */
  slackChannelId: z.string().nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Webhook = z.infer<typeof WebhookSchema>;

/** POST /bots/:id/webhooks */
export const CreateWebhookRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  task: z.string().trim().min(1).max(4000),
  maxPerHour: z.number().int().min(1).max(1000).optional(),
  /** One of the same bot's skills, attached to every event's run (null: none). */
  skillId: IdSchema.nullable().optional(),
  /** The owner's own group; null or "" = none. */
  group: GroupNameSchema.optional(),
  /** M6 step B (X-08): also post each answer in this Slack channel; null = only the thread. */
  slackChannelId: SlackChannelIdSchema.nullable().optional(),
});
export type CreateWebhookRequest = z.infer<typeof CreateWebhookRequestSchema>;
export const UpdateWebhookRequestSchema = CreateWebhookRequestSchema.partial();
export type UpdateWebhookRequest = z.infer<typeof UpdateWebhookRequestSchema>;

/**
 * POST /bots/:id/webhooks (201) and POST /webhooks/:id/rotate: the signing secret, shown this
 * once (stored encrypted; never returned again). Rotating makes the old secret stop working at once.
 */
export const WebhookSecretResponseSchema = z.object({ webhook: WebhookSchema, secret: z.string() });
export type WebhookSecretResponse = z.infer<typeof WebhookSecretResponseSchema>;
/** GET /webhooks/:id, PATCH, POST /webhooks/:id/pause, /resume */
export const WebhookResponseSchema = z.object({ webhook: WebhookSchema });
export type WebhookResponse = z.infer<typeof WebhookResponseSchema>;
/** GET /bots/:id/webhooks — newest first. */
export const WebhooksResponseSchema = z.object({ webhooks: z.array(WebhookSchema) });
export type WebhooksResponse = z.infer<typeof WebhooksResponseSchema>;

export const WebhookEventSchema = z.object({
  id: IdSchema,
  webhookId: IdSchema,
  botId: IdSchema,
  /** The sender's X-Redaktionen-Event-Id (or a hash of timestamp and body when it sent none). */
  eventId: z.string(),
  /** Sent by the owner with POST /webhooks/:id/test. */
  test: z.boolean(),
  status: AutomationRunStatusSchema,
  skipReason: AutomationSkipReasonSchema.nullable(),
  bodyBytes: z.number().int(),
  runId: IdSchema.nullable(),
  costUsd: z.number(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  /** M6 step B: the Slack delivery failed (Swedish); null when delivered or not delivered to Slack. */
  deliveryError: z.string().nullable(),
  checkStatus: SelfCheckStatusSchema.nullable(),
  receivedAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  endedAt: TimestampSchema.nullable(),
});
export type WebhookEvent = z.infer<typeof WebhookEventSchema>;

/** GET /webhooks/:id/events?limit= — newest first. */
export const WebhookEventsResponseSchema = z.object({ events: z.array(WebhookEventSchema) });
export type WebhookEventsResponse = z.infer<typeof WebhookEventsResponseSchema>;

/** POST /webhooks/:id/test — runs like a real event (no signature needed; the owner's session). */
export const TestWebhookRequestSchema = z.object({ payload: JsonObjectSchema.optional() });
export type TestWebhookRequest = z.infer<typeof TestWebhookRequestSchema>;
export const WebhookEventResponseSchema = z.object({ event: WebhookEventSchema });
export type WebhookEventResponse = z.infer<typeof WebhookEventResponseSchema>;

/**
 * The public endpoint POST /hooks/:id (no session). Answers:
 * 202 { status: "accepted" | "skipped", eventId } — accepted (skipped: the bot is paused, over budget …);
 * 200 { status: "duplicate", eventId } — this event id was already received (R-07), nothing runs;
 * 401 — bad or missing signature, or timestamp outside ±5 minutes (also for an unknown id);
 * 409 — the trigger is paused; 413 — body over 256 KB; 429 — over maxPerHour.
 */
export const WebhookDeliveryResponseSchema = z.object({
  status: z.enum(["accepted", "skipped", "duplicate"]),
  eventId: z.string(),
});
export type WebhookDeliveryResponse = z.infer<typeof WebhookDeliveryResponseSchema>;
