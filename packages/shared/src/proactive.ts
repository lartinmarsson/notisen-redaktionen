import { z } from "zod";
import { BotCompetenciesSchema, BotCompetencySchema } from "./bot-competencies.js";
import { GroupNameSchema, IdSchema, TimestampSchema } from "./common.js";
import {
  AutomationRunStatusSchema,
  AutomationSkipReasonSchema,
  RoutineProposalSchema,
  RoutineScheduleSchema,
  SlackChannelIdSchema,
  SelfCheckStatusSchema,
  TimeOfDaySchema,
} from "./automation.js";
import { BoardPostKindSchema, TaskStuckReasonSchema } from "./board.js";

// ------------------------------------------------------------------ scan (P-01, P-02, P-03, P-09, P-11)

/** A scan's own daily budget when the owner has not set one (USD, Europe/Stockholm day). */
export const DEFAULT_PROACTIVE_BUDGET_USD = 1;
/** The default scan schedule: every fourth hour on weekdays, 07–19 (07, 11, 15, 19). */
export const DEFAULT_SCAN_SCHEDULE = { kind: "weekly", days: [1, 2, 3, 4, 5], times: ["07:00", "11:00", "15:00", "19:00"] } as const;

/**
 * A bot's scan (genomsökning): on a schedule the bot looks, with read-only tools, for what in its
 * area needs attention and turns it into suggestions. Off by default. Runs on the Lätt tier in a
 * hidden thread of its own (never the DM); always tainted.
 */
export const ScanWatchSchema = z.object({
  role: z.union([z.literal("general"), BotCompetencySchema]),
  additionalRoles: BotCompetenciesSchema.optional(),
  sources: z.array(z.url({ protocol: /^https?$/, normalize: true, error: "Ange en webbadress som börjar med https:// eller http://." })
    .max(1000).refine((value) => /^https?:\/\/[^/?#@]+(?:[/?][^#]*)?$/.test(value),
      "Ange en offentlig webbadress utan inloggning eller sidankare.")).max(5)
    .transform((values) => [...new Set(values)]),
  changesOnly: z.boolean(),
  /** Opt-in discovery in the existing read-only news scan. No automatic additions. */
  discoverSources: z.boolean().optional(),
  sourceCriteria: z.string().trim().min(2).max(240).regex(/^[\p{L}\p{M}\p{N} ,.-]+$/u, "Ange ämnen eller orter utan länkar.").optional(),
}).refine((w) => !w.changesOnly || w.sources.length > 0, "Lägg till minst en källa.")
  .refine((w) => !w.discoverSources || w.role === "monitor" || w.additionalRoles?.includes("monitor"),
    "Välj Nyhetsbevakare för att få förslag på källor.")
  .refine((w) => !w.additionalRoles?.length || (w.role !== "general" && !w.additionalRoles.includes(w.role)),
    "Kontrollera valda kompetenser.");
export type ScanWatch = z.infer<typeof ScanWatchSchema>;

export const ScanSettingsSchema = z.object({
  botId: IdSchema,
  enabled: z.boolean(),
  /** Same shapes as a routine's schedule (Europe/Stockholm). */
  schedule: RoutineScheduleSchema,
  /** Swedish, e.g. "Vardagar kl. 07:00, kl. 11:00, kl. 15:00 och kl. 19:00". */
  description: z.string(),
  /** null while off (or paused by the budget until pausedUntil). */
  nextScanAt: TimestampSchema.nullable(),
  lastScanAt: TimestampSchema.nullable(),
  /** P-09: the bot's own daily cap for scans and the morning brief, on top of its normal budget. null = no own cap. */
  dailyBudgetUsd: z.number().nullable(),
  /** Spent today on proactive runs (scans, and morning briefs written by this bot). */
  spentTodayUsd: z.number(),
  /** Set when the proactive budget ran out: no scans until then (the next Stockholm day). */
  pausedUntil: TimestampSchema.nullable(),
  /**
   * The owner's free-text rule for what is urgent ("det här är brådskande"). Only with a rule may
   * the bot mark a suggestion urgent; urgent suggestions are delivered outside working hours too.
   */
  urgentRule: z.string().nullable(),
  watch: ScanWatchSchema.nullable().optional(),
  lastCheck: z.object({ changed: z.number(), failed: z.number(), skippedModel: z.boolean() }).nullable().optional(),
});
export type ScanSettings = z.infer<typeof ScanSettingsSchema>;

/** PATCH /bots/:id/scan — any field. Turning it on (re)computes nextScanAt. */
export const UpdateScanSettingsRequestSchema = z.object({
  enabled: z.boolean().optional(),
  schedule: RoutineScheduleSchema.optional(),
  dailyBudgetUsd: z.number().positive().max(1000).nullable().optional(),
  urgentRule: z.string().trim().max(1000).nullable().optional(),
  watch: ScanWatchSchema.nullable().optional(),
});
export type UpdateScanSettingsRequest = z.infer<typeof UpdateScanSettingsRequestSchema>;

export const ScanSettingsResponseSchema = z.object({ scan: ScanSettingsSchema });
export type ScanSettingsResponse = z.infer<typeof ScanSettingsResponseSchema>;

/** Why a scan (or a brief) did not start. */
export const ProactiveSkipReasonSchema = z.enum([
  "previous_active",
  "bot_paused",
  "bot_archived",
  "emergency_stop",
  "budget",
  "no_model",
  "proactive_budget",
  /** M7: the bot's owner is deactivated. */
  "owner_inactive",
]);
export type ProactiveSkipReason = z.infer<typeof ProactiveSkipReasonSchema>;

/** One scan (a run with trigger "scan"). */
export const ScanRunSchema = z.object({
  runId: IdSchema,
  botId: IdSchema,
  status: z.enum(["queued", "running", "waiting_approval", "completed", "failed", "stopped"]),
  manual: z.boolean(),
  costUsd: z.number(),
  /** Suggestions the scan made (duplicates are not counted: they are not saved). */
  suggestions: z.number().int(),
  error: z.string().nullable(),
  createdAt: TimestampSchema,
  endedAt: TimestampSchema.nullable(),
});
export type ScanRun = z.infer<typeof ScanRunSchema>;

/** POST /bots/:id/scan/run ("Kör nu", 202): the scan's run, or why it did not start. */
export const StartScanResponseSchema = z.object({ runId: IdSchema.nullable(), skipped: ProactiveSkipReasonSchema.nullable() });
export type StartScanResponse = z.infer<typeof StartScanResponseSchema>;

export const ScanRunsResponseSchema = z.object({ scans: z.array(ScanRunSchema) });
export type ScanRunsResponse = z.infer<typeof ScanRunsResponseSchema>;

// ------------------------------------------------------------------ suggestions (P-04–P-07)

/** Most suggestions shown per bot and day (P-06); the rest are kept in the list. */
export const SUGGESTIONS_SHOWN_PER_DAY = 5;

/**
 * open: waiting for the owner (in Väntar på dig when `featured` and delivered); snoozed: "Senare",
 * comes back at snoozedUntil; accepted: a run was started; dismissed; routine: made into a routine.
 */
export const SuggestionStatusSchema = z.enum(["open", "snoozed", "accepted", "dismissed", "routine"]);
export type SuggestionStatus = z.infer<typeof SuggestionStatusSchema>;

export const SuggestionSourceSchema = z.object({ title: z.string(), url: z.string().nullable() });
export type SuggestionSource = z.infer<typeof SuggestionSourceSchema>;

export const SuggestionSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  botName: z.string(),
  title: z.string(),
  /** Why it matters. */
  why: z.string(),
  /** What the bot based it on, with links where there are any. */
  sources: z.array(SuggestionSourceSchema),
  /** A yes adds exactly these reviewed URLs to the watch. Never starts an agent run. */
  sourceProposal: z.literal(true).optional(),
  /** What the bot proposes to do. */
  action: z.string(),
  /** Only when the owner has an urgent rule on the bot (ScanSettings.urgentRule). */
  urgent: z.boolean(),
  /** Which part of the owner's rule made it urgent. */
  urgentReason: z.string().nullable(),
  /** The bot's own weight, 1 (low) – 3 (high); part of the hub's ranking. */
  importance: z.number().int().min(1).max(3),
  /** A board post the suggestion is about: accepting it lets the bot take the post (S-11). */
  boardPostId: IdSchema.nullable(),
  status: SuggestionStatusSchema,
  /** Among the day's top 5 for the bot (P-06); false = in the list only. */
  featured: z.boolean(),
  /** False while held outside the owner's working hours (P-10). A snooze does not change it (M5 step C). */
  delivered: z.boolean(),
  /**
   * M5 step C: when it last reached the owner (null while held). Kept while snoozed; set anew when a snoozed
   * suggestion comes back (or null if it comes back outside working hours and is held).
   */
  deliveredAt: TimestampSchema.nullable(),
  /** Set while status is "snoozed": when it comes back. A snooze is status + this, never `delivered`. */
  snoozedUntil: TimestampSchema.nullable(),
  decidedAt: TimestampSchema.nullable(),
  /** accepted: the run (null until it has started, e.g. while the thread is busy). */
  runId: IdSchema.nullable(),
  /** routine: the routine made from it. */
  routineId: IdSchema.nullable(),
  /** The scan that made it. */
  scanRunId: IdSchema.nullable(),
  /** The Stockholm day it was made (YYYY-MM-DD). */
  day: z.string(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

/** GET /bots/:id/suggestions and GET /suggestions. Newest first; `before` pages. */
export const SuggestionsQuerySchema = z.object({
  status: SuggestionStatusSchema.optional(),
  /** "true": the day's shown ones; "false": the rest (the list to browse). */
  featured: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: TimestampSchema.optional(),
});
export type SuggestionsQuery = z.infer<typeof SuggestionsQuerySchema>;

export const SuggestionsResponseSchema = z.object({ suggestions: z.array(SuggestionSchema), nextBefore: TimestampSchema.nullable() });
export type SuggestionsResponse = z.infer<typeof SuggestionsResponseSchema>;
export const SuggestionResponseSchema = z.object({ suggestion: SuggestionSchema });
export type SuggestionResponse = z.infer<typeof SuggestionResponseSchema>;

/** POST /suggestions/:id/accept — a normal run in the bot's thread on Standard (default) or Tung. */
export const AcceptSuggestionRequestSchema = z.object({ tier: z.enum(["standard", "heavy"]).optional() });
export type AcceptSuggestionRequest = z.infer<typeof AcceptSuggestionRequestSchema>;

/** A "föreslå inte sånt här" rule on the bot; the scan's system text lists them. */
export const SuggestionRuleSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  text: z.string(),
  /** The dismissed suggestion it came from (null when written directly). */
  suggestionId: IdSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type SuggestionRule = z.infer<typeof SuggestionRuleSchema>;

/** POST /suggestions/:id/dismiss — `neverAgain` saves a rule (`rule`, or one made from the title). */
export const DismissSuggestionRequestSchema = z.object({
  neverAgain: z.boolean().optional(),
  rule: z.string().trim().min(1).max(1000).optional(),
});
export type DismissSuggestionRequest = z.infer<typeof DismissSuggestionRequestSchema>;
export const DismissSuggestionResponseSchema = z.object({ suggestion: SuggestionSchema, rule: SuggestionRuleSchema.nullable() });
export type DismissSuggestionResponse = z.infer<typeof DismissSuggestionResponseSchema>;

/** POST /suggestions/:id/snooze — default: the owner's next working morning. */
export const SnoozeSuggestionRequestSchema = z.object({ until: TimestampSchema.optional() });
export type SnoozeSuggestionRequest = z.infer<typeof SnoozeSuggestionRequestSchema>;

/**
 * POST /suggestions/:id/routine — a routine proposal from the suggested action (parser, then the
 * Lätt model). The owner confirms with POST /bots/:id/routines and `suggestionId`.
 * 422 "suggestion_no_schedule" when the action says nothing about when (M5 step C); 422 "routine_unparseable"
 * for other text that cannot be read.
 */
export const SuggestionRoutineResponseSchema = z.object({ suggestion: SuggestionSchema, proposal: RoutineProposalSchema });
export type SuggestionRoutineResponse = z.infer<typeof SuggestionRoutineResponseSchema>;

export const CreateSuggestionRuleRequestSchema = z.object({ text: z.string().trim().min(1).max(1000) });
export type CreateSuggestionRuleRequest = z.infer<typeof CreateSuggestionRuleRequestSchema>;
export const SuggestionRulesResponseSchema = z.object({ rules: z.array(SuggestionRuleSchema) });
export type SuggestionRulesResponse = z.infer<typeof SuggestionRulesResponseSchema>;
export const SuggestionRuleResponseSchema = z.object({ rule: SuggestionRuleSchema });
export type SuggestionRuleResponse = z.infer<typeof SuggestionRuleResponseSchema>;

// ------------------------------------------------------------------ notifications and quiet hours (N-01, N-02, P-10)

/**
 * approval: a bot waits for your approval; connector_auth: a connector needs you to sign in;
 * suggestion: a new suggestion; run_failed, routine_paused, proactive_budget: errors; brief: the morning brief.
 */
export const NotificationKindSchema = z.enum([
  "approval",
  "connector_auth",
  "suggestion",
  "run_failed",
  "routine_paused",
  "proactive_budget",
  "brief",
  /** A bot asks you to log in for it in the browser's live view (W-04). */
  "browser_login",
  /** M6 (L-05): a reflection made improvement proposals (not mandatory). */
  "improvement",
  /** M7 step C: a connector trigger paused (three failures in a row, or its tool can no longer be polled). */
  "trigger_paused",
  /** M8 step A (U-08): an admin moved a bot to you (link: the bot). */
  "bot_transferred",
  /** M8 step B (G-12): a bot's daily budget stopped its work today (mandatory; link: the bot, where the budget is set). */
  "budget_reached",
  /** M8 step B (G-12): a bot has used 80 % of its daily budget today (not mandatory; link: the bot). */
  "budget_warning",
  /** An external Slack bot (another system's app) tried to talk with one of your bots (once a day per bot and external bot; link: the bot). */
  "slack_external_bot",
]);
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

/** M8 step B (G-12): the share of a bot's daily budget at which its owner is warned (once per day). */
export const BUDGET_WARNING_SHARE = 0.8;

/** N-02: approvals and errors always notify; these cannot be turned off. */
export const MANDATORY_NOTIFICATION_KINDS = [
  "approval",
  "run_failed",
  "routine_paused",
  "proactive_budget",
  "browser_login",
  "trigger_paused",
  "budget_reached",
] as const satisfies readonly NotificationKind[];

export const NotificationLinkSchema = z.object({
  type: z.enum(["approval", "suggestion", "report_decision", "run", "routine", "connector", "brief", "bot", "browser_login", "improvement", "connector_trigger"]),
  id: IdSchema,
});
export type NotificationLink = z.infer<typeof NotificationLinkSchema>;

export const NotificationSchema = z.object({
  id: IdSchema,
  kind: NotificationKindSchema,
  botId: IdSchema.nullable(),
  botName: z.string().nullable(),
  /** Swedish. */
  title: z.string(),
  body: z.string(),
  link: NotificationLinkSchema.nullable(),
  /** Delivered outside working hours (an urgent suggestion). */
  urgent: z.boolean(),
  read: z.boolean(),
  createdAt: TimestampSchema,
  /** When it reached you (later than createdAt when held outside working hours). */
  deliveredAt: TimestampSchema,
});
export type Notification = z.infer<typeof NotificationSchema>;

/** Identical targets from the bell and Web Push. The server verifies ownership on each read and decision. */
export function pendingHref(link: NotificationLink, botId: string | null): string {
  if (link.type === "report_decision") return `/vantar?beslut=${link.id}${botId ? "&chatt=" + botId : ""}`;
  if (link.type === "suggestion") return `/vantar?forslag=${link.id}`;
  return "/vantar";
}

/** GET /notifications — delivered ones only, newest first. */
export const NotificationsQuerySchema = z.object({
  unread: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: TimestampSchema.optional(),
});
export type NotificationsQuery = z.infer<typeof NotificationsQuerySchema>;
export const NotificationsResponseSchema = z.object({
  notifications: z.array(NotificationSchema),
  unreadCount: z.number().int(),
  nextBefore: TimestampSchema.nullable(),
});
export type NotificationsResponse = z.infer<typeof NotificationsResponseSchema>;

/** POST /notifications/read — given ids, or all delivered ones when `ids` is left out. */
export const MarkNotificationsReadRequestSchema = z.object({ ids: z.array(IdSchema).max(500).optional() });
export type MarkNotificationsReadRequest = z.infer<typeof MarkNotificationsReadRequestSchema>;
export const UnreadCountResponseSchema = z.object({ unreadCount: z.number().int() });
export type UnreadCountResponse = z.infer<typeof UnreadCountResponseSchema>;

/** A person's working hours (Europe/Stockholm). Default Monday–Friday 07:00–19:00. */
export const WorkHoursSchema = z
  .object({
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    from: TimeOfDaySchema,
    to: TimeOfDaySchema,
  })
  .refine((w) => w.from < w.to, { message: "Arbetstiden måste sluta efter att den börjar", path: ["to"] });
export type WorkHours = z.infer<typeof WorkHoursSchema>;

/** Per kind: true = notify. Mandatory kinds are always true. */
export const NotificationKindTogglesSchema = z.partialRecord(NotificationKindSchema, z.boolean());
export type NotificationKindToggles = z.infer<typeof NotificationKindTogglesSchema>;

export const BriefSettingsSchema = z.object({
  enabled: z.boolean(),
  /** Swedish time; the brief comes on working days (WorkHours.days). Default 07:00. */
  time: TimeOfDaySchema,
  nextBriefAt: TimestampSchema.nullable(),
});
export type BriefSettings = z.infer<typeof BriefSettingsSchema>;

export const NotificationSettingsSchema = z.object({
  workHours: WorkHoursSchema,
  /** The person's choice per kind (every kind listed). */
  kinds: z.record(NotificationKindSchema, z.boolean()),
  mandatoryKinds: z.array(NotificationKindSchema),
  /** Per bot: overrides of `kinds` for that bot (only the kinds set). */
  bots: z.array(z.object({ botId: IdSchema, botName: z.string(), kinds: NotificationKindTogglesSchema })),
  brief: BriefSettingsSchema,
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;

/** PATCH /notifications/settings — any part. Turning a mandatory kind off is a 400. */
export const UpdateNotificationSettingsRequestSchema = z.object({
  workHours: WorkHoursSchema.optional(),
  kinds: NotificationKindTogglesSchema.optional(),
  brief: z.object({ enabled: z.boolean().optional(), time: TimeOfDaySchema.optional() }).optional(),
});
export type UpdateNotificationSettingsRequest = z.infer<typeof UpdateNotificationSettingsRequestSchema>;

/** PUT /notifications/settings/bots/:botId — replaces that bot's overrides ({} = follow the person's choice). */
export const BotNotificationSettingsRequestSchema = z.object({ kinds: NotificationKindTogglesSchema });
export type BotNotificationSettingsRequest = z.infer<typeof BotNotificationSettingsRequestSchema>;
export const NotificationSettingsResponseSchema = z.object({ settings: NotificationSettingsSchema });
export type NotificationSettingsResponse = z.infer<typeof NotificationSettingsResponseSchema>;

// ------------------------------------------------------------------ morning brief (P-08)

export const BriefDataSchema = z.object({
  since: TimestampSchema,
  until: TimestampSchema,
  bots: z.array(
    z.object({
      botId: IdSchema,
      name: z.string(),
      suggestions: z.array(z.object({ id: IdSchema, title: z.string(), urgent: z.boolean(), status: SuggestionStatusSchema })),
      completed: z.array(z.object({ runId: IdSchema, trigger: z.string(), summary: z.string().nullable() })),
      failed: z.array(z.object({ runId: IdSchema, trigger: z.string(), error: z.string().nullable() })),
      routineResults: z.array(
        z.object({
          routineId: IdSchema,
          name: z.string(),
          status: AutomationRunStatusSchema,
          result: z.string().nullable(),
          error: z.string().nullable(),
        }),
      ),
    }),
  ),
  openApprovals: z.array(z.object({ id: IdSchema, botId: IdSchema, botName: z.string(), summary: z.string() })),
  todaysRoutines: z.array(z.object({ routineId: IdSchema, botId: IdSchema, botName: z.string(), name: z.string(), at: TimestampSchema })),
  /** Stuck tasks ("Fastnat") that concern the person: created by them, or their bot is responsible or checks it. Missing on older briefs. */
  stuckTasks: z
    .array(z.object({ postId: IdSchema, number: z.number().int(), title: z.string(), reason: TaskStuckReasonSchema }))
    .optional(),
});
export type BriefData = z.infer<typeof BriefDataSchema>;

/**
 * model: written by the person's main bot (Lätt/Standard) in its thread; template: a fixed text
 * (no main bot, no model, or the bot could not write it); empty: nothing to report.
 */
export const BriefKindSchema = z.enum(["model", "template", "empty"]);
export type BriefKind = z.infer<typeof BriefKindSchema>;

export const BriefSchema = z.object({
  id: IdSchema,
  kind: BriefKindSchema,
  /** writing: the main bot is writing it (text empty until done). */
  status: z.enum(["writing", "done"]),
  botId: IdSchema.nullable(),
  runId: IdSchema.nullable(),
  /** The row in the main bot's thread (null without a main bot). */
  messageId: IdSchema.nullable(),
  text: z.string(),
  data: BriefDataSchema,
  costUsd: z.number(),
  manual: z.boolean(),
  createdAt: TimestampSchema,
  completedAt: TimestampSchema.nullable(),
});
export type Brief = z.infer<typeof BriefSchema>;

export const BriefsResponseSchema = z.object({ briefs: z.array(BriefSchema) });
export type BriefsResponse = z.infer<typeof BriefsResponseSchema>;
/** POST /briefs/run ("Kör nu", 202). */
export const BriefResponseSchema = z.object({ brief: BriefSchema });
export type BriefResponse = z.infer<typeof BriefResponseSchema>;

// ------------------------------------------------------------------ board triggers (R-08, S-11)

/**
 * A new open post on the board that matches: `area` (contained in the post's area, any case),
 * `kind`, and `words` (any of them in the title or text). Empty = every new post.
 */
export const BoardTriggerFilterSchema = z.object({
  area: z.string().trim().max(200).nullable(),
  kind: BoardPostKindSchema.nullable(),
  words: z.array(z.string().trim().min(1).max(100)).max(20),
});
export type BoardTriggerFilter = z.infer<typeof BoardTriggerFilterSchema>;

export const BoardTriggerSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  name: z.string(),
  task: z.string(),
  filter: BoardTriggerFilterSchema,
  paused: z.boolean(),
  lastEventAt: TimestampSchema.nullable(),
  /** The bot's skill each matching post's run uses (R-10); a deleted or disabled skill makes the run fail. */
  skillId: IdSchema.nullable(),
  /** The owner's own group (GroupNameSchema); null = none. */
  group: z.string().nullable(),
  /** M6 step B (X-08): each run's answer is also posted in this Slack channel; null = only the bot's thread. */
  slackChannelId: z.string().nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type BoardTrigger = z.infer<typeof BoardTriggerSchema>;

export const CreateBoardTriggerRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  task: z.string().trim().min(1).max(4000),
  filter: BoardTriggerFilterSchema.partial().optional(),
  /** One of the same bot's skills, attached to every run (null: none). */
  skillId: IdSchema.nullable().optional(),
  /** The owner's own group; null or "" = none. */
  group: GroupNameSchema.optional(),
  /** M6 step B (X-08): also post each answer in this Slack channel; null = only the thread. */
  slackChannelId: SlackChannelIdSchema.nullable().optional(),
});
export type CreateBoardTriggerRequest = z.infer<typeof CreateBoardTriggerRequestSchema>;
export const UpdateBoardTriggerRequestSchema = CreateBoardTriggerRequestSchema.partial();
export type UpdateBoardTriggerRequest = z.infer<typeof UpdateBoardTriggerRequestSchema>;

/** One matching post: a run in the bot's thread, or skipped (bot blocked, or `loop`). */
export const BoardTriggerEventSchema = z.object({
  id: IdSchema,
  triggerId: IdSchema,
  botId: IdSchema,
  boardPostId: IdSchema,
  postTitle: z.string(),
  status: AutomationRunStatusSchema,
  skipReason: AutomationSkipReasonSchema.nullable(),
  runId: IdSchema.nullable(),
  costUsd: z.number(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  /** M6 step B: the Slack delivery failed (Swedish); null when delivered or not delivered to Slack. */
  deliveryError: z.string().nullable(),
  checkStatus: SelfCheckStatusSchema.nullable(),
  createdAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  endedAt: TimestampSchema.nullable(),
});
export type BoardTriggerEvent = z.infer<typeof BoardTriggerEventSchema>;

export const BoardTriggerResponseSchema = z.object({ trigger: BoardTriggerSchema });
export type BoardTriggerResponse = z.infer<typeof BoardTriggerResponseSchema>;
export const BoardTriggersResponseSchema = z.object({ triggers: z.array(BoardTriggerSchema) });
export type BoardTriggersResponse = z.infer<typeof BoardTriggersResponseSchema>;
export const BoardTriggerEventsResponseSchema = z.object({ events: z.array(BoardTriggerEventSchema) });
export type BoardTriggerEventsResponse = z.infer<typeof BoardTriggerEventsResponseSchema>;
