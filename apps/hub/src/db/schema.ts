import { sql } from "drizzle-orm";
import { boolean, customType, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type {
  ActionCategory,
  ActorType,
  ApprovalChoice,
  ApprovalReason,
  ApprovalSlack,
  ApprovalStatus,
  Avatar,
  BotAutonomy,
  ConnectorAccess,
  ConnectorWriteRule,
  ConnectorAuthMode,
  ConnectorKind,
  ConnectorTransport,
  BotStatus,
  FeedbackRating,
  MemoryCreatedBy,
  MemoryScope,
  MessageStatus,
  ModelPurpose,
  ReasoningEffort,
  ProviderKind,
  Role,
  RunStatus,
  SenderType,
  ToolCallCode,
  ToolCallSearch,
  ToolCallOutcome,
  ToolClass,
  ToolCallErrorCode,
  ToolLimit,
  ToolRule,
  AskPolicy,
  AskEntryRule,
  ExchangeKind,
  ExchangeStatus,
  RunTrigger,
  MessageKind,
  MessageSystemKind,
  AddressReason,
  BoardCommentKind,
  BoardPostKind,
  BoardPostStatus,
  TaskPriority,
  ModelTier,
  SelfCheckMode,
  ToolLoading,
  RoutineSchedule,
  ScanWatch,
  RoutineDelivery,
  RoutineStatus,
  RoutinePausedReason,
  RoutineRunTrigger,
  AutomationRunStatus,
  AutomationSkipReason,
  SelfCheckStatus,
  TierReason,
  BoardTriggerFilter,
  ConnectorTriggerFilter,
  ConnectorTriggerKind,
  ConnectorTriggerMode,
  ConnectorTriggerPausedReason,
  ConnectorTriggerPollOutcome,
  TriggerSourcePaths,
  BriefData,
  BriefKind,
  NotificationKind,
  NotificationKindToggles,
  SuggestionSource,
  SuggestionStatus,
  WorkHours,
  BrowserApproval,
  BrowserLoginStatus,
  MessageFile,
  SkillVersionChange,
  RunReviewStatus,
  ReflectionStatus,
  ProactiveSkipReason,
  ImprovementKind,
  ImprovementStatus,
  ImprovementChange,
  ImprovementBefore,
  ImprovementApplied,
  InstructionChangeKind,
  SlackConnectionStatus,
  SlackMessageInfo,
  SlackRequestStatus,
} from "@redaktionen/shared";
import type { RunState } from "../engine/state.js";
import type { ChatMessage } from "../providers/types.js";

const id = () => uuid("id").primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();
const money = (name: string) => numeric(name, { precision: 14, scale: 6, mode: "number" });

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").$type<Role>().notNull().default("member"),
  lastLoginAt: ts("last_login_at"),
  /** Working hours (P-10); null = Monday–Friday 07:00–19:00, Europe/Stockholm. */
  workHours: jsonb("work_hours").$type<WorkHours>(),
  /** Which notification kinds the person wants (N-02); missing = on. */
  notificationKinds: jsonb("notification_kinds").$type<NotificationKindToggles>().notNull().default({}),
  /** The morning brief (P-08): on/off, time, and when the next one is due. */
  briefEnabled: boolean("brief_enabled").notNull().default(true),
  briefTime: text("brief_time").notNull().default("07:00"),
  briefNextAt: ts("brief_next_at"),
  briefLastAt: ts("brief_last_at"),
  /** M6 (L-02): the person's own review model; null = the admin's default. */
  reviewModelId: uuid("review_model_id"),
  /** M6 step B: the person's Slack member id (set by the person or an admin), how the Slack bridge knows them. */
  slackMemberId: text("slack_member_id").unique(),
  /** M7 (U-01): Google's stable id (`sub`), stored at the first Google sign-in; cleared when an admin changes the e-mail. */
  googleSub: text("google_sub").unique(),
  /** M7: set while an admin has deactivated the person: no sign-in, no sessions, their bots take no new work. */
  deactivatedAt: ts("deactivated_at"),
  createdAt: createdAt(),
});

/**
 * M7: one Google sign-in in progress (state, nonce, PKCE verifier), single use and short-lived. Only a hash
 * of the state is stored; the browser holds the state in a cookie too, so a callback must come from the
 * browser that started it.
 */
export const authLoginStates = pgTable("auth_login_states", {
  id: id(),
  stateHash: text("state_hash").notNull().unique(),
  nonce: text("nonce").notNull(),
  codeVerifier: text("code_verifier").notNull(),
  /** A path in the app to return to (validated: starts with one "/"). */
  returnTo: text("return_to").notNull().default("/"),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    deviceClient: text("device_client"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** Small key/value store for admin settings. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

export const providers = pgTable("providers", {
  id: id(),
  name: text("name").notNull().unique(),
  kind: text("kind").$type<ProviderKind>().notNull(),
  baseUrl: text("base_url"),
  /** AES-256-GCM, see lib/crypto.ts. */
  apiKeyEncrypted: text("api_key_encrypted"),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const models = pgTable(
  "models",
  {
    id: id(),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => providers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    displayName: text("display_name").notNull(),
    inputPricePerMTok: money("input_price_per_mtok").notNull().default(0),
    outputPricePerMTok: money("output_price_per_mtok").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    /** "chat": answers in threads. "image": makes pictures (create_image); never a bot's model. */
    purpose: text("purpose").$type<ModelPurpose>().notNull().default("chat"),
    supportsImages: boolean("supports_images").notNull().default(false),
    /** The maker (L-02): set by an admin when vendorSet, else guessed from the name (see engine/vendor.ts). */
    vendor: text("vendor"),
    vendorSet: boolean("vendor_set").notNull().default(false),
    /** M6 step C: prompt caching (OpenRouter only), default off; price per million cached input tokens. */
    promptCaching: boolean("prompt_caching").notNull().default(false),
    cachedInputPricePerMTok: money("cached_input_price_per_mtok"),
    /** Speed: how much the model thinks before answering (sent as reasoning_effort); null = the provider's default, nothing sent. */
    reasoningEffort: text("reasoning_effort").$type<ReasoningEffort>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("models_provider_name_uq").on(t.providerId, t.name)],
);

/**
 * Sections: a person's own headings in the sidebar for sorting their bots. Sorting only; deleting one
 * leaves its bots without a section.
 */
export const botSections = pgTable(
  "bot_sections",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Order in the sidebar, lowest first. */
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("bot_sections_owner_name_uq").on(t.ownerId, sql`lower(${t.name})`)],
);

export const bots = pgTable(
  "bots",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    label: text("label"),
    area: text("area"),
    instructions: text("instructions"),
    avatar: jsonb("avatar").$type<Avatar>().notNull(),
    modelId: uuid("model_id").references(() => models.id, { onDelete: "set null" }),
    status: text("status").$type<BotStatus>().notNull().default("idle"),
    errorMessage: text("error_message"),
    paused: boolean("paused").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    pinned: boolean("pinned").notNull().default(false),
    /** The owner's section in the sidebar (sorting only); null = none. */
    sectionId: uuid("section_id").references(() => botSections.id, { onDelete: "set null" }),
    hidden: boolean("hidden").notNull().default(false),
    isPrimary: boolean("is_primary").notNull().default(false),
    notifications: boolean("notifications").notNull().default(true),
    dailyBudgetUsd: money("daily_budget_usd"),
    /** Who among colleagues' bots may ask this bot (S-03): ask | listed | none. */
    askPolicy: text("ask_policy").$type<AskPolicy>().notNull().default("ask"),
    /** Model tiers (B-04): modelId is Standard; null light/heavy uses Standard. */
    lightModelId: uuid("light_model_id").references(() => models.id, { onDelete: "set null" }),
    heavyModelId: uuid("heavy_model_id").references(() => models.id, { onDelete: "set null" }),
    /** Fallback per tier (B-07). */
    lightFallbackModelId: uuid("light_fallback_model_id").references(() => models.id, { onDelete: "set null" }),
    standardFallbackModelId: uuid("standard_fallback_model_id").references(() => models.id, { onDelete: "set null" }),
    heavyFallbackModelId: uuid("heavy_fallback_model_id").references(() => models.id, { onDelete: "set null" }),
    /** Null inherits the shared reserve. Only false opts out. */
    useDefaultFallback: boolean("use_default_fallback"),
    smartMemory: boolean("smart_memory"),
    /** Lock (B-08): a tier or one model for every task. */
    lockedTier: text("locked_tier").$type<ModelTier>(),
    lockedModelId: uuid("locked_model_id").references(() => models.id, { onDelete: "set null" }),
    /** Self-check before delivery (L-01). */
    selfCheck: text("self_check").$type<SelfCheckMode>().notNull().default("scheduled"),
    /** The scan (P-01): off by default; schedule null = every fourth hour on weekdays 07–19. */
    scanEnabled: boolean("scan_enabled").notNull().default(false),
    /** W-02: off until the owner turns it on. */
    browserEnabled: boolean("browser_enabled").notNull().default(false),
    /**
     * "Fri surfning": the owner lets the bot open any address and click, type and press keys on any site
     * without asking (the leak guard and the per-site rule do not ask). Only the owner sets it, never a bot.
     * A site with a strong login (G-08) still asks, and G-06 is unchanged.
     */
    freeBrowsing: boolean("free_browsing").notNull().default(false),
    /** Självständighet (shared BotAutonomySchema): how often the bot asks. Only the owner sets it, never a bot. */
    autonomy: text("autonomy").$type<BotAutonomy>().notNull().default("ask"),
    /** M1: background extraction of lasting facts from the owner's messages (on by default; only the owner sets it). */
    autoMemory: boolean("auto_memory").notNull().default(true),
    /** M7 step B: how connector tools reach the model (all | search | auto). */
    toolLoading: text("tool_loading").$type<ToolLoading>().notNull().default("auto"),
    scanSchedule: jsonb("scan_schedule").$type<RoutineSchedule>(),
    scanAnchorAt: ts("scan_anchor_at"),
    scanNextAt: ts("scan_next_at"),
    scanLastAt: ts("scan_last_at"),
    /** Board posts created after this were already shown to a scan (S-11). */
    scanBoardSince: ts("scan_board_since"),
    scanWatch: jsonb("scan_watch").$type<ScanWatch>(),
    scanCheck: jsonb("scan_check").$type<{
      hashes: (string | null)[];
      partHashes?: (string[] | null)[];
      changed: number;
      failed: number;
      skippedModel: boolean;
    }>(),
    /** P-09: the daily cap for scans and briefs (USD); null = none of its own. */
    proactiveBudgetUsd: money("proactive_budget_usd").default(1),
    /** The proactive budget ran out: no scans until then. */
    proactivePausedUntil: ts("proactive_paused_until"),
    /** M8 step B (G-12): the Stockholm day ("2026-12-06") the owner was last told the daily budget stopped work. */
    budgetNotifiedOn: text("budget_notified_on"),
    /** M8 step B (G-12): the Stockholm day the owner was last warned that the daily budget is nearly used. */
    budgetWarnedOn: text("budget_warned_on"),
    /** The owner's free-text rule for urgent suggestions (P-10). */
    urgentRule: text("urgent_rule"),
    /** Per-bot notification overrides (N-02). */
    notificationKinds: jsonb("notification_kinds").$type<NotificationKindToggles>().notNull().default({}),
    /** M6 (L-04): the weekly reflection: off by default; ISO weekday and Stockholm time. */
    reflectionEnabled: boolean("reflection_enabled").notNull().default(false),
    reflectionDay: integer("reflection_day").notNull().default(5),
    reflectionTime: text("reflection_time").notNull().default("15:00"),
    reflectionNextAt: ts("reflection_next_at"),
    reflectionLastAt: ts("reflection_last_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("bots_owner_name_uq").on(t.ownerId, sql`lower(${t.name})`),
    uniqueIndex("bots_one_primary_uq")
      .on(t.ownerId)
      .where(sql`${t.isPrimary}`),
    index("bots_section_idx").on(t.sectionId),
  ],
);

/** private: one owner + one bot. group / bot_to_bot are reserved for milestone 2. */
export const threads = pgTable("threads", {
  id: id(),
  /** scan: a bot's hidden scan thread (never shown as its DM). */
  type: text("type").$type<"private" | "group" | "bot_to_bot" | "scan" | "reflection" | "slack">().notNull(),
  title: text("title"),
  /**
   * Speed: where the history given to the model starts. It only moves forward, in large steps, so the
   * start of the context stays the same between runs (the provider's prompt cache keeps hitting).
   */
  historyAnchorAt: ts("history_anchor_at"),
  createdAt: createdAt(),
});

export const threadParticipants = pgTable(
  "thread_participants",
  {
    id: id(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("thread_participants_thread_idx").on(t.threadId),
    index("thread_participants_bot_idx").on(t.botId),
    index("thread_participants_user_idx").on(t.userId),
  ],
);

/** Per thread and user: everything up to lastReadAt has been read. */
export const threadReads = pgTable(
  "thread_reads",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastReadAt: ts("last_read_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.userId] })],
);

export const runs = pgTable(
  "runs",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    trigger: text("trigger").$type<RunTrigger>().notNull(),
    /** trigger "exchange" / "handoff": the exchange this run answers or works on. */
    exchangeId: uuid("exchange_id"),
    /** trigger "board_post": the post the owner gave the bot. */
    boardPostId: uuid("board_post_id"),
    /** Runs in a group chat (the group's thread). */
    groupId: uuid("group_id"),
    /** trigger "routine": the routine and its history row. */
    routineId: uuid("routine_id"),
    routineRunId: uuid("routine_run_id"),
    /** trigger "webhook": the trigger and the event. */
    webhookId: uuid("webhook_id"),
    webhookEventId: uuid("webhook_event_id"),
    /** trigger "suggestion" / "brief" / "board_trigger". */
    suggestionId: uuid("suggestion_id"),
    briefId: uuid("brief_id"),
    boardTriggerId: uuid("board_trigger_id"),
    boardTriggerEventId: uuid("board_trigger_event_id"),
    /** trigger "connector_trigger" (M7 step C): the trigger and the event. */
    connectorTriggerId: uuid("connector_trigger_id"),
    connectorTriggerEventId: uuid("connector_trigger_event_id"),
    /** A scan or brief the owner started with "Kör nu". */
    manual: boolean("manual").notNull().default(false),
    /** The skill the run uses (R-10) and the version used; set at start or by use_skill. */
    skillId: uuid("skill_id"),
    skillName: text("skill_name"),
    skillVersion: integer("skill_version"),
    triggerMessageId: uuid("trigger_message_id"),
    status: text("status").$type<RunStatus>().notNull(),
    statusLine: text("status_line"),
    error: text("error"),
    modelId: uuid("model_id").references(() => models.id, { onDelete: "set null" }),
    modelName: text("model_name"),
    /** Lock from the person's message or the routine (B-08), applied when the run starts. */
    requestedTier: text("requested_tier").$type<ModelTier>(),
    requestedModelId: uuid("requested_model_id"),
    /** The chosen tier and why (B-05). */
    tier: text("tier").$type<ModelTier>(),
    tierReason: text("tier_reason").$type<TierReason>(),
    tierNote: text("tier_note"),
    /** The model that failed when the fallback took over (B-07). */
    fallbackFromModelName: text("fallback_from_model_name"),
    /** M7 step B: how the latest model call got connector tools: "all" or "search"; null before any call. */
    toolLoading: text("tool_loading").$type<"all" | "search">(),
    /** Speed: how long each model call of the run took (see RunTiming); null on runs from before it was measured. */
    timings: jsonb("timings").$type<RunTiming[]>(),
    /** Self-check before delivery (L-01, B-06): outcome, the problems found, its cost, the correction's tier. */
    checkStatus: text("check_status").$type<SelfCheckStatus>(),
    checkNote: text("check_note"),
    checkCostUsd: money("check_cost_usd").notNull().default(0),
    escalatedTier: text("escalated_tier").$type<ModelTier>(),
    escalatedModelName: text("escalated_model_name"),
    /** M6 (L-02): an important task gets the independent review. */
    important: boolean("important").notNull().default(false),
    /**
     * M6 step E: the run read outside content (web, mail, files, a webhook, another bot …); kept after the run's
     * state is cleared. Set when the run ends; null = not known (runs that ended before step E), read as true.
     */
    tainted: boolean("tainted"),
    /** A mail source was read or received in this run. History-only exposure does not propagate forever. */
    untrustedMail: boolean("untrusted_mail"),
    reviewStatus: text("review_status").$type<RunReviewStatus>(),
    reviewNote: text("review_note"),
    reviewModelId: uuid("review_model_id"),
    reviewModelName: text("review_model_name"),
    reviewProviderName: text("review_provider_name"),
    answerProviderName: text("answer_provider_name"),
    /** M6 step B: how independence was decided ("vendor" or "provider") and the makers compared. */
    reviewIndependence: text("review_independence").$type<"vendor" | "provider">(),
    answerVendor: text("answer_vendor"),
    reviewerVendor: text("reviewer_vendor"),
    reviewRemarks: jsonb("review_remarks").$type<string[]>().notNull().default([]),
    reviewCorrected: boolean("review_corrected").notNull().default(false),
    reviewCostUsd: money("review_cost_usd").notNull().default(0),
    /** trigger "reflection" (M6, L-04). */
    reflectionId: uuid("reflection_id"),
    /** trigger "slack" (M6 step B): the Slack thread the run answers in. */
    slackThreadId: uuid("slack_thread_id"),
    /** How a stopped run was stopped (StopKind: user, paused, budget …); null otherwise. */
    stopKind: text("stop_kind"),
    steps: integer("steps").notNull().default(0),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    costUsd: money("cost_usd").notNull().default(0),
    costEstimated: boolean("cost_estimated").notNull().default(false),
    /** Persisted loop state so a parked run can resume after a restart. */
    state: jsonb("state").$type<RunState>(),
    /** Last prompt in a completed private chat. Only identifiers, never note text. */
    memorySelection: jsonb("memory_selection").$type<{ ownerId: string; profile: string[]; recalled: string[]; linked: string[] }>(),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
    createdAt: createdAt(),
    /** Bumped by a trigger on every UPDATE (strictly increasing, see migration 0003). */
    updatedAt: updatedAt(),
  },
  (t) => [
    index("runs_bot_created_idx").on(t.botId, t.createdAt),
    index("runs_skill_idx").on(t.skillId),
    index("runs_thread_created_idx").on(t.threadId, t.createdAt),
    index("runs_trigger_message_idx").on(t.triggerMessageId),
    // Never two active runs in one thread.
    uniqueIndex("runs_one_active_per_thread_uq")
      .on(t.threadId)
      .where(sql`${t.status} in ('queued', 'running', 'waiting_approval')`),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    senderType: text("sender_type").$type<SenderType>().notNull(),
    senderUserId: uuid("sender_user_id").references(() => users.id, { onDelete: "set null" }),
    senderBotId: uuid("sender_bot_id").references(() => bots.id, { onDelete: "set null" }),
    reportDecision: jsonb("report_decision").$type<import("@redaktionen/shared").ReportDecision>(),
    text: text("text").notNull(),
    replyToId: uuid("reply_to_id"),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    status: text("status").$type<MessageStatus>().notNull().default("complete"),
    /** A user message handed to a run that was already active. */
    steered: boolean("steered").notNull().default(false),
    /** A draft the self-check found problems in; the corrected answer follows. */
    superseded: boolean("superseded").notNull().default(false),
    /** M6 step E: the person marked the message important (or it started a run an important skill made important). */
    important: boolean("important").notNull().default(false),
    /** M6 step E: review | self_check on the hub's system rows about them; null otherwise. */
    systemKind: text("system_kind").$type<MessageSystemKind>(),
    /** chat | handoff | board_post (see MessageKind). */
    kind: text("kind").$type<MessageKind>().notNull().default("chat"),
    exchangeId: uuid("exchange_id"),
    boardPostId: uuid("board_post_id"),
    routineId: uuid("routine_id"),
    webhookId: uuid("webhook_id"),
    suggestionId: uuid("suggestion_id"),
    briefId: uuid("brief_id"),
    boardTriggerId: uuid("board_trigger_id"),
    connectorTriggerId: uuid("connector_trigger_id"),
    /** M8 step B: the event a connector trigger's row started (null elsewhere). */
    connectorTriggerEventId: uuid("connector_trigger_event_id"),
    /** Group chats: whom the message addressed (bot ids, in order) and why (AddressReason). */
    addressedBotIds: jsonb("addressed_bot_ids").$type<string[]>(),
    addressedReason: text("addressed_reason").$type<AddressReason>(),
    /** V-07: files attached (a person's upload, or a file a bot handed over with share_file). */
    files: jsonb("files").$type<MessageFile[]>().notNull().default([]),
    /** M6 step B: a message in a Slack thread — who wrote it in Slack (SlackMessageInfo); null elsewhere. */
    slack: jsonb("slack").$type<SlackMessageInfo>(),
    /** The Slack message ts (unique per hub thread: an event arriving twice is stored once). */
    slackTs: text("slack_ts"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("messages_thread_created_idx").on(t.threadId, t.createdAt),
    uniqueIndex("messages_slack_ts_uq")
      .on(t.threadId, t.slackTs)
      .where(sql`${t.slackTs} is not null`),
    index("messages_thread_created_id_idx").on(t.threadId, t.createdAt, t.id),
    index("messages_run_idx").on(t.runId),
    index("messages_exchange_idx")
      .on(t.exchangeId)
      .where(sql`${t.exchangeId} is not null`),
    index("messages_fts_idx").using("gin", sql`to_tsvector('swedish', ${t.text})`),
  ],
);

export const messageFeedback = pgTable(
  "message_feedback",
  {
    id: id(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    rating: text("rating").$type<FeedbackRating>().notNull(),
    comment: text("comment"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("message_feedback_uq").on(t.messageId, t.userId)],
);

export const toolRules = pgTable(
  "tool_rules",
  {
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    rule: text("rule").$type<ToolRule>(),
    /** The limits under rule allow_within; null otherwise. */
    limits: jsonb("limits").$type<ToolLimit[]>(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.botId, t.tool] })],
);

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id").notNull(),
    toolCallId: uuid("tool_call_id").notNull(),
    tool: text("tool").notNull(),
    categories: jsonb("categories").$type<ActionCategory[]>().notNull(),
    summary: text("summary").notNull(),
    /** rule: the bot's rule asked; external_content: memory write in a run that read outside content. */
    reason: text("reason").$type<ApprovalReason>().notNull().default("rule"),
    /** Connector tools: which connector (no FK, the card outlives a deleted connector). */
    connectorId: uuid("connector_id"),
    connectorName: text("connector_name"),
    /** Reviewed connector tool whose server says it stays inside the app (openWorldHint false): "Ändrar i <app>". */
    connectorInternal: boolean("connector_internal").notNull().default(false),
    /** The server's display title for a connector tool (null for built-ins). */
    toolTitle: text("tool_title"),
    /** Set when the run answers another bot's question. */
    exchangeId: uuid("exchange_id"),
    /** Set when the run is a turn in a group chat. */
    groupId: uuid("group_id"),
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
    editedArguments: jsonb("edited_arguments").$type<Record<string, unknown>>(),
    /** ask_owner (reason "choice"): question, answers and the one chosen. */
    choice: jsonb("choice").$type<ApprovalChoice>(),
    /** Browser / vault cards (milestone 5). */
    browser: jsonb("browser").$type<BrowserApproval>(),
    status: text("status").$type<ApprovalStatus>().notNull().default("pending"),
    resolutionNote: text("resolution_note"),
    /** M6 step C: closed without a decision because a new message was written (status "cancelled"). */
    closedByMessage: boolean("closed_by_message").notNull().default(false),
    /** M7 step A2: the Slack conversation the card came from (null outside Slack). */
    slack: jsonb("slack").$type<ApprovalSlack>(),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    /** M8 step A: who decided, by name as it was then (history stays readable). */
    decidedByName: text("decided_by_name"),
    /** M8 step A (G-04): decided by the owner's substitute. */
    decidedAsSubstitute: boolean("decided_as_substitute").notNull().default(false),
    decidedAt: ts("decided_at"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("approvals_owner_status_idx").on(t.ownerId, t.status),
    index("approvals_run_idx").on(t.runId),
    // Open cards: the expiry sweep, a thread's cards closed by a new message, a bot's open cards.
    index("approvals_pending_expires_idx")
      .on(t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
    index("approvals_pending_thread_idx")
      .on(t.threadId)
      .where(sql`${t.status} = 'pending'`),
    index("approvals_pending_bot_idx")
      .on(t.botId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const toolCalls = pgTable(
  "tool_calls",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    /** The id the model gave the call (used to match the tool result). */
    modelCallId: text("model_call_id").notNull(),
    tool: text("tool").notNull(),
    toolClass: text("tool_class").$type<ToolClass>().notNull(),
    categories: jsonb("categories").$type<ActionCategory[]>().notNull(),
    /** Redacted copy of the arguments. */
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
    outcome: text("outcome").$type<ToolCallOutcome>().notNull(),
    error: text("error"),
    /** Machine-readable reason for `error` (ToolCallErrorCode). */
    errorCode: text("error_code").$type<ToolCallErrorCode>(),
    durationMs: integer("duration_ms"),
    approvalId: uuid("approval_id"),
    connectorId: uuid("connector_id"),
    connectorName: text("connector_name"),
    /** ask_bot calls: the exchange. */
    exchangeId: uuid("exchange_id"),
    /** run_code: the structured result (ToolCallCode); owner only. */
    codeResult: jsonb("code_result").$type<ToolCallCode>(),
    /** M7 step B, search_tools: the hits the model saw (ToolCallSearch). */
    searchResult: jsonb("search_result").$type<ToolCallSearch>(),
    /** Server-derived reference from a successful call, never a model argument or article body. */
    editorial: jsonb("editorial").$type<{
      ownerId: string; site: "hub" | "riks" | "bild" | "web" | "leif"; action: "draft" | "update" | "publish" | "upload" | "inspect";
      collect?: { story?: string; phase: "card" | "review" | "search" | "images" | "draft" | "ready" | "live" | "ack" | "confirmed"; hashes?: string[] };
      /** For a web source, article is the hash of the final URL without a fragment. */
      article: string; imageHash?: string; linkHash?: string; category?: string;
      titleHash?: string; excerptHash?: string;
      /** Optional evidence from a live Riks read for legacy direct publications. */
      publicationKey?: string; publishedAtMs?: number;
    }>(),
    createdAt: createdAt(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("tool_calls_run_idx").on(t.runId)],
);

export const memoryNotes = pgTable(
  "memory_notes",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").$type<MemoryScope>().notNull(),
    /** Set for scope "bot"; deleting the bot deletes its notes. */
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "cascade" }),
    /** Section membership is checked at read time. A removed section never widens the audience. */
    sectionId: uuid("section_id"),
    protected: boolean("protected"),
    expiresAt: ts("expires_at"),
    archivedAt: ts("archived_at"),
    trashedAt: ts("trashed_at"),
    reason: text("reason"),
    createdByBotId: uuid("created_by_bot_id").references(() => bots.id, { onDelete: "set null" }),
    text: text("text").notNull(),
    sourceMessageId: uuid("source_message_id").references(() => messages.id, {
      onDelete: "set null",
    }),
    replacesId: uuid("replaces_id"),
    replacedById: uuid("replaced_by_id"),
    /** M1: "auto" (background extraction) or "request" (the bot's remember). */
    createdBy: text("created_by").$type<MemoryCreatedBy>().notNull().default("request"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("memory_notes_owner_idx").on(t.ownerId, t.scope)],
);

/**
 * M1: one row per (bot, thread) for the background memory extraction. A finished run a person started sets dueAt
 * (every later one pushes it ahead again: debounce); the scheduler takes due rows. cursorAt is the newest of the
 * person's messages already read, so each message is read once.
 */
export const memoryJobs = pgTable(
  "memory_jobs",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    /** null: nothing waiting. */
    dueAt: ts("due_at"),
    /** The latest run that asked for the job: the call's cost and timing are added to it. */
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    cursorAt: ts("cursor_at"),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("memory_jobs_bot_thread_uq").on(t.botId, t.threadId), index("memory_jobs_due_idx").on(t.dueAt)],
);

/** Append-only: UPDATE, DELETE and TRUNCATE are rejected by triggers (see migrations). */
export const events = pgTable(
  "events",
  {
    id: id(),
    createdAt: createdAt(),
    actorType: text("actor_type").$type<ActorType>().notNull(),
    actorId: uuid("actor_id"),
    type: text("type").notNull(),
    objectType: text("object_type"),
    objectId: uuid("object_id"),
    /** No foreign keys: entries outlive deleted bots. */
    botId: uuid("bot_id"),
    ownerId: uuid("owner_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index("events_bot_created_idx").on(t.botId, t.createdAt),
    index("events_created_idx").on(t.createdAt),
    // Keyset paging by (created_at, id).
    index("events_created_id_idx").on(t.createdAt, t.id),
  ],
);

export const outbox = pgTable("outbox", {
  id: id(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  botId: uuid("bot_id"),
  runId: uuid("run_id"),
  to: text("to").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  transport: text("transport").notNull(),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- connectors (milestone 2)

/** Encrypted JSON blobs: "v1:…" strings from lib/crypto (G-10). Never returned by the API. */
export interface ConnectorSecrets {
  /** Static headers, name → value. */
  headers?: Record<string, string>;
  /** shared_secret value. */
  sharedSecret?: string;
  /** oauth: admin-entered client secret. */
  clientSecret?: string;
  /** Command: environment variables. */
  env?: Record<string, string>;
}

export interface ConnectorOAuthConfig {
  scope: string | null;
  /** Admin-entered client id; null → dynamic client registration. */
  clientId: string | null;
}

/** Cached discovery and dynamic registration (client secret, if any, is encrypted separately). */
export interface ConnectorOAuthState {
  authorizationServerUrl?: string;
  metadata?: Record<string, unknown>;
  resource?: string | null;
  registered?: {
    clientId: string;
    clientSecretEnc: string | null;
    redirectUri: string;
    registeredAt: string;
    /** How the server registered the client to send its secret (token_endpoint_auth_method). Absent on older registrations. */
    authMethod?: string;
  };
}

export const connectors = pgTable(
  "connectors",
  {
    id: id(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    iconInitial: text("icon_initial").notNull(),
    iconColor: text("icon_color").notNull(),
    kind: text("kind").$type<ConnectorKind>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    url: text("url"),
    transport: text("transport").$type<ConnectorTransport>().notNull().default("auto"),
    detectedTransport: text("detected_transport").$type<"streamable_http" | "sse">(),
    headerNames: jsonb("header_names").$type<string[]>().notNull().default([]),
    authMode: text("auth_mode").$type<ConnectorAuthMode>().notNull(),
    authHeaderName: text("auth_header_name"),
    authPrefix: text("auth_prefix"),
    secretLabel: text("secret_label"),
    oauth: jsonb("oauth").$type<ConnectorOAuthConfig>(),
    oauthState: jsonb("oauth_state").$type<ConnectorOAuthState>().notNull().default({}),
    command: text("command"),
    args: jsonb("args").$type<string[]>().notNull().default([]),
    envNames: jsonb("env_names").$type<string[]>().notNull().default([]),
    userSecretEnv: text("user_secret_env"),
    /** Encrypted JSON of ConnectorSecrets. */
    secretsEnc: text("secrets_enc"),
    /** Bumped when anything a live session depends on changes (sessions reconnect). */
    configVersion: integer("config_version").notNull().default(1),
    lastSyncAt: ts("last_sync_at"),
    lastSyncError: text("last_sync_error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("connectors_slug_uq").on(t.slug), uniqueIndex("connectors_name_uq").on(sql`lower(${t.name})`)],
);

export const connectorTools = pgTable(
  "connector_tools",
  {
    id: id(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    /** Name on the MCP server. */
    name: text("name").notNull(),
    /** Name offered to models. */
    modelName: text("model_name").notNull(),
    title: text("title"),
    description: text("description").notNull(),
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>().notNull(),
    annotations: jsonb("annotations").$type<Record<string, unknown>>().notNull().default({}),
    /** sha256 of description + schema + annotations; a change drops the review. */
    contentHash: text("content_hash").notNull(),
    suggestedClass: text("suggested_class").$type<ToolClass>().notNull(),
    suggestedCategories: jsonb("suggested_categories").$type<ActionCategory[]>().notNull(),
    toolClass: text("tool_class").$type<ToolClass>().notNull(),
    categories: jsonb("categories").$type<ActionCategory[]>().notNull(),
    reviewed: boolean("reviewed").notNull().default(false),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: ts("reviewed_at"),
    /** contentHash and description at the last review (null if never reviewed). */
    reviewedHash: text("reviewed_hash"),
    reviewedDescription: text("reviewed_description"),
    available: boolean("available").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("connector_tools_name_uq").on(t.connectorId, t.name), uniqueIndex("connector_tools_model_name_uq").on(t.modelName)],
);

/** One person's account on one connector. */
export const connectorConnections = pgTable(
  "connector_connections",
  {
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").$type<"connected" | "needs_auth">().notNull(),
    statusMessage: text("status_message"),
    /** user_secret: the person's key, encrypted. */
    secretEnc: text("secret_enc"),
    /** oauth: encrypted access and refresh tokens. */
    accessTokenEnc: text("access_token_enc"),
    refreshTokenEnc: text("refresh_token_enc"),
    tokenType: text("token_type"),
    scope: text("scope"),
    expiresAt: ts("expires_at"),
    connectedAt: ts("connected_at"),
    /** The person's own name for this account (at most 80 characters); gone when they disconnect. */
    accountLabel: text("account_label"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.connectorId, t.userId] })],
);

/** An OAuth sign-in in progress. Single use, bound to the session that started it, 10 minutes. */
export const connectorOAuthStates = pgTable("connector_oauth_states", {
  /** sha256 of the state parameter. */
  stateHash: text("state_hash").primaryKey(),
  connectorId: uuid("connector_id")
    .notNull()
    .references(() => connectors.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** sha256 of the session token that started the sign-in. */
  sessionHash: text("session_hash").notNull(),
  codeVerifierEnc: text("code_verifier_enc").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: createdAt(),
});

export const botConnectors = pgTable(
  "bot_connectors",
  {
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    access: text("access").$type<ConnectorAccess>().notNull(),
    /** With read_write: "allow" lets reviewed writes without delete/pay/sign through without a card (owner only). */
    writeRule: text("write_rule").$type<ConnectorWriteRule>().notNull().default("ask"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.botId, t.connectorId] })],
);

/**
 * One bot asking another (kind "ask", ask_bot) or handing a task over (kind "handoff",
 * hand_off). A question is answered in a run of its own, in a thread of its own for the
 * exchange (threads.type "bot_to_bot"), never in the owner's DM. A hand-over is worked on in
 * the recipient's own thread with its owner, and the sender does not wait.
 */
export const exchanges = pgTable(
  "exchanges",
  {
    id: id(),
    kind: text("kind").$type<ExchangeKind>().notNull().default("ask"),
    askerBotId: uuid("asker_bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    askerOwnerId: uuid("asker_owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The asker's run, parked while the exchange is open. */
    askerRunId: uuid("asker_run_id").references(() => runs.id, { onDelete: "set null" }),
    /** The asker's ask_bot tool call. */
    askerToolCallId: uuid("asker_tool_call_id"),
    targetBotId: uuid("target_bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    targetOwnerId: uuid("target_owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** ask: the exchange's own thread (created when the recipient starts). handoff: the recipient's DM thread, once delivered. */
    threadId: uuid("thread_id").references(() => threads.id, { onDelete: "set null" }),
    targetRunId: uuid("target_run_id").references(() => runs.id, { onDelete: "set null" }),
    /** ask: the question. handoff: the summary. */
    question: text("question").notNull(),
    context: text("context"),
    /** handoff: what remains. */
    remaining: text("remaining"),
    /** handoff: the files' paths in the recipient's workspace ("/workspace/överlämningar/…"). */
    files: jsonb("files").$type<string[]>().notNull().default([]),
    /** Bot ids that asked before the asker, oldest first; the asker is the last link. */
    chain: jsonb("chain").$type<string[]>().notNull().default([]),
    depth: integer("depth").notNull(),
    crossOwner: boolean("cross_owner").notNull(),
    status: text("status").$type<ExchangeStatus>().notNull(),
    answer: text("answer"),
    declineReason: text("decline_reason"),
    statusMessage: text("status_message"),
    errorCode: text("error_code").$type<ToolCallErrorCode>(),
    /** Cost of the recipient's run (booked on the recipient bot through runs.cost_usd). */
    costUsd: money("cost_usd").notNull().default(0),
    permissionDecidedBy: uuid("permission_decided_by").references(() => users.id, { onDelete: "set null" }),
    permissionDecidedAt: ts("permission_decided_at"),
    expiresAt: ts("expires_at").notNull(),
    finishedAt: ts("finished_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("exchanges_asker_bot_idx").on(t.askerBotId, t.createdAt),
    index("exchanges_target_bot_idx").on(t.targetBotId, t.createdAt),
    index("exchanges_open_idx")
      .on(t.status)
      .where(sql`${t.status} in ('awaiting_permission', 'running')`),
  ],
);

/** Who among colleagues may ask a bot (S-03): one entry per asking bot or per person. */
export const botAskEntries = pgTable(
  "bot_ask_entries",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    subjectBotId: uuid("subject_bot_id").references(() => bots.id, { onDelete: "cascade" }),
    subjectUserId: uuid("subject_user_id").references(() => users.id, { onDelete: "cascade" }),
    rule: text("rule").$type<AskEntryRule>().notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("bot_ask_entries_bot_uq")
      .on(t.botId, t.subjectBotId)
      .where(sql`${t.subjectBotId} is not null`),
    uniqueIndex("bot_ask_entries_user_uq")
      .on(t.botId, t.subjectUserId)
      .where(sql`${t.subjectUserId} is not null`),
  ],
);

/**
 * Work waiting for a bot's own thread to be free (a hand-over, a board post given by the
 * owner). Survives restarts; started oldest first when the thread has no active run.
 */
export const runQueue = pgTable(
  "run_queue",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    /** The run trigger the started run gets: handoff, board_post, message (a person's group message) or group_turn. */
    trigger: text("trigger")
      .$type<
        "handoff" | "board_post" | "message" | "group_turn" | "routine" | "webhook" | "suggestion" | "brief" | "board_trigger" | "connector_trigger"
      >()
      .notNull(),
    /** The row already shown in the thread (kind handoff / board_post). */
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    exchangeId: uuid("exchange_id"),
    boardPostId: uuid("board_post_id"),
    /** trigger "routine" / "webhook": the history row the run belongs to. */
    routineRunId: uuid("routine_run_id"),
    webhookEventId: uuid("webhook_event_id"),
    /** trigger "suggestion" (with the tier the owner chose), "brief", "board_trigger". */
    suggestionId: uuid("suggestion_id"),
    requestedTier: text("requested_tier").$type<ModelTier>(),
    /** A private message can pin a model instead of a tier, just like runs.requestedModelId. */
    requestedModelId: uuid("requested_model_id"),
    /** A private task explicitly queued as a separate turn. Never combined with adjacent DMs. */
    independent: boolean("independent"), // NULL for existing rows means ordinary queued work.
    briefId: uuid("brief_id"),
    boardTriggerEventId: uuid("board_trigger_event_id"),
    connectorTriggerEventId: uuid("connector_trigger_event_id"),
    status: text("status").$type<"waiting" | "started" | "cancelled">().notNull().default("waiting"),
    /** A waiting private card reserves its own future run ID when the decision is saved. */
    runId: uuid("run_id"),
    createdAt: createdAt(),
    startedAt: ts("started_at"),
  },
  (t) => [
    index("run_queue_waiting_idx")
      .on(t.threadId, t.createdAt)
      .where(sql`${t.status} = 'waiting'`),
  ],
);

/** The team's board (S-10). Everyone sees every post. */
export const boardPosts = pgTable(
  "board_posts",
  {
    id: id(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    area: text("area"),
    kind: text("kind").$type<BoardPostKind>().notNull(),
    status: text("status").$type<BoardPostStatus>().notNull().default("open"),
    /** The person, or the bot's owner. */
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    authorBotId: uuid("author_bot_id").references(() => bots.id, { onDelete: "set null" }),
    authorBotName: text("author_bot_name"),
    takenByUserId: uuid("taken_by_user_id").references(() => users.id, { onDelete: "set null" }),
    takenByBotId: uuid("taken_by_bot_id").references(() => bots.id, { onDelete: "set null" }),
    takenByBotName: text("taken_by_bot_name"),
    result: text("result"),
    tainted: boolean("tainted").notNull().default(false),
    /** Board triggers whose runs led to this post (R-08): none of them fires on it again. */
    triggerChain: jsonb("trigger_chain").$type<string[]>().notNull().default([]),
    takenAt: ts("taken_at"),
    doneAt: ts("done_at"),
    // ---- tasks (kind "task"); the responsible bot is taken_by_*. Null / defaults on other posts.
    /** Running number from board_task_number_seq (#12). */
    taskNumber: integer("task_number"),
    /** One active editorial case per owner and normalized article. */
    caseKey: text("case_key"),
    priority: text("priority").$type<TaskPriority>(),
    deadline: ts("deadline"),
    affects: text("affects"),
    /** "Klart när". */
    expected: text("expected"),
    /** The bot that checks the work; null = the creator (person, or the creating bot's owner) checks it. */
    verifierBotId: uuid("verifier_bot_id").references(() => bots.id, { onDelete: "set null" }),
    verifierBotName: text("verifier_bot_name"),
    verifierUserId: uuid("verifier_user_id").references(() => users.id, { onDelete: "set null" }),
    evidence: text("evidence"),
    submittedAt: ts("submitted_at"),
    reopenCount: integer("reopen_count").notNull().default(0),
    /** Bots in the chain of tasks that led to this one (no ping-pong between bots, S-09). */
    taskChain: jsonb("task_chain").$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("board_posts_created_idx").on(t.createdAt),
    index("board_posts_status_idx").on(t.status),
    uniqueIndex("board_posts_task_number_uq").on(t.taskNumber),
  ],
);

export const boardComments = pgTable(
  "board_comments",
  {
    id: id(),
    postId: uuid("post_id")
      .notNull()
      .references(() => boardPosts.id, { onDelete: "cascade" }),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    authorBotId: uuid("author_bot_id").references(() => bots.id, { onDelete: "set null" }),
    authorBotName: text("author_bot_name"),
    /** comment, or on tasks: evidence, approved, rejected (the reason). */
    kind: text("kind").$type<BoardCommentKind>().notNull().default("comment"),
    text: text("text").notNull(),
    tainted: boolean("tainted").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("board_comments_post_idx").on(t.postId, t.createdAt)],
);

/**
 * A group chat: a thread (threads.type "group") with its person and 2–6 bots. Members are the
 * thread's participants (bot rows; the person as a user row), so bots of other owners can be
 * added later without a new table.
 */
export const groups = pgTable(
  "groups",
  {
    id: id(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** False: the name is suggested from the members' names and follows them. */
    nameIsCustom: boolean("name_is_custom").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("groups_thread_uq").on(t.threadId), index("groups_owner_idx").on(t.ownerId)],
);

// ---------------------------------------------------------------- proactivity (milestone 4)

/**
 * A follow-up the bot booked for itself (schedule_followup): a routine row that runs once, at `at`.
 * Never part of the routine API; while pending its next_run_at is the time, once taken it is null.
 */
export type OnceSchedule = { kind: "once"; at: string };
export type StoredRoutineSchedule = RoutineSchedule | OnceSchedule;

/**
 * A routine (R-01–R-05): the owner's task on a schedule, run in the bot's own thread. The
 * scheduler takes due rows with FOR UPDATE SKIP LOCKED, so a time never starts twice.
 * Follow-ups (schedule "once") share the table, the scheduler and the run hooks.
 */
export const routines = pgTable(
  "routines",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    task: text("task").notNull(),
    sourceText: text("source_text"),
    schedule: jsonb("schedule").$type<StoredRoutineSchedule>().notNull(),
    /** Intervals count from here (saved, rescheduled or resumed). */
    anchorAt: ts("anchor_at").notNull(),
    tier: text("tier").$type<ModelTier>(),
    modelId: uuid("model_id").references(() => models.id, { onDelete: "set null" }),
    delivery: text("delivery").$type<RoutineDelivery>().notNull().default("thread"),
    status: text("status").$type<RoutineStatus>().notNull().default("active"),
    pausedReason: text("paused_reason").$type<RoutinePausedReason>(),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    nextRunAt: ts("next_run_at"),
    lastRunAt: ts("last_run_at"),
    proposedByBot: boolean("proposed_by_bot").notNull().default(false),
    /** R-10: the bot's skill every run uses; a deleted or disabled skill fails the run. */
    skillId: uuid("skill_id"),
    /** The owner's own grouping (a short name), null = none. */
    group: text("group_name"),
    /** M6 (L-02): its runs get the independent review. */
    important: boolean("important").notNull().default(false),
    /** M6 step B (X-08): delivery "slack": the channel. */
    slackChannelId: text("slack_channel_id"),
    /** Read-only Socket Mode binding for this specific background watch. */
    slackWatchId: text("slack_watch_id"),
    slackWatchTokenEnc: text("slack_watch_token_enc"),
    slackWatchLastAt: ts("slack_watch_last_at"),
    /** Server-pinned grant, never accepted in routine forms or model arguments. */
    newsMandate: jsonb("news_mandate").$type<import("../gateway/news-mandate.js").NewsMandate>(),
    reportMandate: jsonb("report_mandate").$type<import("../automation/report-mandate.js").ReportMandate>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("routines_bot_idx").on(t.botId),
    index("routines_due_idx")
      .on(t.nextRunAt)
      .where(sql`${t.status} = 'active'`),
  ],
);

/** History per routine (R-04): one row per due time or "Kör nu", also when skipped. */
// Keep durable receipts separate from the model's transcript and routine history.
export const reportCases = pgTable("report_cases", {
  id: id(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  botId: uuid("bot_id").notNull().references(() => bots.id, { onDelete: "cascade" }),
  routineId: uuid("routine_id").notNull().references(() => routines.id, { onDelete: "cascade" }),
  runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
  messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
  sourceKey: text("source_key").notNull(),
  reportId: uuid("report_id"),
  articleId: uuid("article_id"),
  phase: text("phase").notNull(),
  payload: jsonb("payload").$type<import("../automation/reports.js").ReportPayload>().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  uniqueIndex("report_cases_source").on(t.ownerId, t.sourceKey),
  uniqueIndex("report_cases_report").on(t.ownerId, t.reportId),
  uniqueIndex("report_cases_message").on(t.messageId),
  uniqueIndex("report_cases_writer").on(t.ownerId, t.articleId).where(sql`${t.phase} = 'applying'`),
]);

export const routineRuns = pgTable(
  "routine_runs",
  {
    id: id(),
    routineId: uuid("routine_id")
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").notNull(),
    trigger: text("trigger").$type<RoutineRunTrigger>().notNull(),
    /** A quiet check queues directly on its history row, without a message in the chat. */
    backgroundThreadId: uuid("background_thread_id"),
    /** A partial or interrupted Slack read cannot be the next check's lower bound. */
    slackWindowIncomplete: boolean("slack_window_incomplete"),
    status: text("status").$type<AutomationRunStatus>().notNull(),
    skipReason: text("skip_reason").$type<AutomationSkipReason>(),
    scheduledFor: ts("scheduled_for").notNull(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    costUsd: money("cost_usd").notNull().default(0),
    result: text("result"),
    error: text("error"),
    deliveredTo: text("delivered_to").$type<RoutineDelivery>(),
    boardPostId: uuid("board_post_id"),
    deliveryError: text("delivery_error"),
    createdAt: createdAt(),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
  },
  (t) => [
    index("routine_runs_routine_idx").on(t.routineId, t.createdAt),
    // At most one queued or running run per routine (the next is skipped meanwhile).
    uniqueIndex("routine_runs_one_active_uq")
      .on(t.routineId)
      .where(sql`${t.status} in ('queued', 'running')`),
  ],
);

/** A webhook trigger (R-06): its own URL and an encrypted signing secret. */
export const webhooks = pgTable(
  "webhooks",
  {
    id: id(),
    /** Dedicated, notification-only Messenger inbox. Never inferred from unauthenticated headers. */
    relayInbox: boolean("relay_inbox"),
    collectGrant: jsonb("collect_grant").$type<import("../gateway/collect.js").CollectGrant>(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    task: text("task").notNull(),
    /** AES-256-GCM (lib/crypto). Never returned after creation or rotation (G-10). */
    secretEnc: text("secret_enc").notNull(),
    secretCreatedAt: ts("secret_created_at").notNull(),
    paused: boolean("paused").notNull().default(false),
    maxPerHour: integer("max_per_hour").notNull().default(60),
    /** R-05: failed runs in a row (a completed run or resuming resets it); three pause the webhook. */
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastEventAt: ts("last_event_at"),
    /** R-10: the bot's skill every event's run uses. */
    skillId: uuid("skill_id"),
    /** The owner's own grouping (a short name), null = none. */
    group: text("group_name"),
    /** M6 step B (X-08): also post each answer in this Slack channel. */
    slackChannelId: text("slack_channel_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("webhooks_bot_idx").on(t.botId)],
);

/** One accepted event (R-07: an event id runs once per trigger). */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: id(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").notNull(),
    eventId: text("event_id").notNull(),
    test: boolean("test").notNull().default(false),
    /** The raw body as received (at most the route's limit); untrusted. */
    body: text("body").notNull(),
    bodyBytes: integer("body_bytes").notNull(),
    status: text("status").$type<AutomationRunStatus>().notNull(),
    skipReason: text("skip_reason").$type<AutomationSkipReason>(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    costUsd: money("cost_usd").notNull().default(0),
    result: text("result"),
    error: text("error"),
    /** M6 step B: the Slack delivery failed. */
    deliveryError: text("delivery_error"),
    /** sha256 of the request's signature: the same signed request is accepted once, whatever event id it carries. */
    signatureHash: text("signature_hash"),
    receivedAt: ts("received_at").notNull(),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
  },
  (t) => [
    uniqueIndex("webhook_events_event_uq").on(t.webhookId, t.eventId),
    uniqueIndex("webhook_events_signature_uq").on(t.webhookId, t.signatureHash),
    index("webhook_events_received_idx").on(t.webhookId, t.receivedAt),
  ],
);

// ---------------------------------------------------------------- proactivity, step B

/** A suggestion from a scan (P-04–P-07). */
export const suggestions = pgTable(
  "suggestions",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scanRunId: uuid("scan_run_id"),
    title: text("title").notNull(),
    why: text("why").notNull(),
    sources: jsonb("sources").$type<SuggestionSource[]>().notNull().default([]),
    action: text("action").notNull(),
    urgent: boolean("urgent").notNull().default(false),
    urgentReason: text("urgent_reason"),
    importance: integer("importance").notNull().default(2),
    boardPostId: uuid("board_post_id"),
    /** Normalized title for duplicate checks. */
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").$type<SuggestionStatus>().notNull().default("open"),
    featured: boolean("featured").notNull().default(false),
    /** Stockholm day (YYYY-MM-DD) it was made: at most 5 featured per bot and day. */
    day: text("day").notNull(),
    /** null while held outside working hours (or not featured). */
    deliveredAt: ts("delivered_at"),
    snoozedUntil: ts("snoozed_until"),
    decidedAt: ts("decided_at"),
    runId: uuid("run_id"),
    routineId: uuid("routine_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("suggestions_bot_created_idx").on(t.botId, t.createdAt),
    index("suggestions_owner_status_idx").on(t.ownerId, t.status),
    index("suggestions_scan_idx").on(t.scanRunId),
  ],
);

/** "Föreslå inte sånt här" (P-05): rules the scan's system text lists. */
export const suggestionRules = pgTable(
  "suggestion_rules",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    suggestionId: uuid("suggestion_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("suggestion_rules_bot_idx").on(t.botId)],
);

/** In-app notifications (N-01). Held (deliveredAt null) outside working hours unless urgent (P-10). */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "set null" }),
    kind: text("kind").$type<NotificationKind>().notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    linkType: text("link_type"),
    linkId: uuid("link_id"),
    urgent: boolean("urgent").notNull().default(false),
    deliveredAt: ts("delivered_at"),
    readAt: ts("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_user_delivered_idx").on(t.userId, t.deliveredAt),
    index("notifications_held_idx")
      .on(t.userId)
      .where(sql`${t.deliveredAt} is null`),
  ],
);

/** The morning brief (P-08), one row per brief. */
export const briefs = pgTable(
  "briefs",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "set null" }),
    runId: uuid("run_id"),
    messageId: uuid("message_id"),
    kind: text("kind").$type<BriefKind>().notNull(),
    status: text("status").$type<"writing" | "done">().notNull(),
    text: text("text").notNull().default(""),
    data: jsonb("data").$type<BriefData>().notNull(),
    costUsd: money("cost_usd").notNull().default(0),
    manual: boolean("manual").notNull().default(false),
    createdAt: createdAt(),
    completedAt: ts("completed_at"),
  },
  (t) => [index("briefs_user_created_idx").on(t.userId, t.createdAt)],
);

/** A board trigger (R-08): a new matching post on the board starts the owner's task. */
export const boardTriggers = pgTable(
  "board_triggers",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    task: text("task").notNull(),
    filter: jsonb("filter").$type<BoardTriggerFilter>().notNull(),
    paused: boolean("paused").notNull().default(false),
    /** R-05: failed runs in a row (a completed run or resuming resets it); three pause the trigger. */
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastEventAt: ts("last_event_at"),
    /** R-10: the bot's skill every matching post's run uses. */
    skillId: uuid("skill_id"),
    /** The owner's own grouping (a short name), null = none. */
    group: text("group_name"),
    /** M6 step B (X-08): also post each answer in this Slack channel. */
    slackChannelId: text("slack_channel_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("board_triggers_bot_idx").on(t.botId)],
);

/** One matching post per trigger (history, R-04 style). */
export const boardTriggerEvents = pgTable(
  "board_trigger_events",
  {
    id: id(),
    triggerId: uuid("trigger_id")
      .notNull()
      .references(() => boardTriggers.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").notNull(),
    boardPostId: uuid("board_post_id").notNull(),
    postTitle: text("post_title").notNull(),
    /** The post's chain plus this trigger: posts its run writes carry it (no loops). */
    chain: jsonb("chain").$type<string[]>().notNull().default([]),
    status: text("status").$type<AutomationRunStatus>().notNull(),
    skipReason: text("skip_reason").$type<AutomationSkipReason>(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    costUsd: money("cost_usd").notNull().default(0),
    result: text("result"),
    error: text("error"),
    /** M6 step B: the Slack delivery failed. */
    deliveryError: text("delivery_error"),
    createdAt: createdAt(),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
  },
  (t) => [
    uniqueIndex("board_trigger_events_post_uq").on(t.triggerId, t.boardPostId),
    index("board_trigger_events_created_idx").on(t.triggerId, t.createdAt),
  ],
);

// ------------------------------------------------------------------ M7 step C: connector triggers (R-08, new mail / new file)

/** An item as stored on an event: what the history shows, plus a short snippet and folder for the run (≤300 chars). */
export interface ConnectorTriggerStoredItem {
  externalId: string;
  title: string | null;
  from: string | null;
  time: string | null;
  link: string | null;
  snippet: string | null;
  folder: string | null;
  /** M8 step B: mail with attachments (null/absent: the source does not say). */
  hasAttachment?: boolean | null;
  /** M8 step B: the file's mime type (null/absent: the source does not say). */
  mime?: string | null;
}

/** A connector trigger: the hub polls a read tool with the owner's connection and fires the task for new items. */
export const connectorTriggers = pgTable(
  "connector_triggers",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ConnectorTriggerKind>().notNull(),
    name: text("name").notNull(),
    task: text("task").notNull(),
    filter: jsonb("filter").$type<ConnectorTriggerFilter>().notNull(),
    mode: text("mode").$type<ConnectorTriggerMode>().notNull().default("batch"),
    intervalMinutes: integer("interval_minutes").notNull().default(15),
    paused: boolean("paused").notNull().default(false),
    pausedReason: text("paused_reason").$type<ConnectorTriggerPausedReason>(),
    pauseNote: text("pause_note"),
    pausedAt: ts("paused_at"),
    /** R-05: failed polls and failed runs in a row (a good poll or a completed run resets it). */
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    /** What failed last (a good poll only resets failures of polls; a completed run resets both). */
    lastFailureKind: text("last_failure_kind").$type<"poll" | "run">(),
    lastPollAt: ts("last_poll_at"),
    lastPollOutcome: text("last_poll_outcome").$type<ConnectorTriggerPollOutcome>(),
    lastError: text("last_error"),
    /** The last poll that read the source (ok or baseline): the watermark `{{since}}` looks back from. */
    lastOkPollAt: ts("last_ok_poll_at"),
    nextPollAt: ts("next_poll_at"),
    /** The next poll records what is there without firing (first poll, owner reactivated, resumed after a long pause). */
    baselineNeeded: boolean("baseline_needed").notNull().default(true),
    /** "Bevakar från …": set by each baseline. */
    watchingSince: ts("watching_since"),
    lastEventAt: ts("last_event_at"),
    skillId: uuid("skill_id"),
    group: text("group_name"),
    slackChannelId: text("slack_channel_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("connector_triggers_bot_idx").on(t.botId),
    index("connector_triggers_due_idx")
      .on(t.nextPollAt)
      .where(sql`${t.paused} = false`),
  ],
);

/** One run (batch: a poll's new items; each: one item), or skipped. */
export const connectorTriggerEvents = pgTable(
  "connector_trigger_events",
  {
    id: id(),
    triggerId: uuid("trigger_id")
      .notNull()
      .references(() => connectorTriggers.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").notNull(),
    items: jsonb("items").$type<ConnectorTriggerStoredItem[]>().notNull(),
    status: text("status").$type<AutomationRunStatus>().notNull(),
    skipReason: text("skip_reason").$type<AutomationSkipReason>(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    costUsd: money("cost_usd").notNull().default(0),
    result: text("result"),
    error: text("error"),
    deliveryError: text("delivery_error"),
    createdAt: createdAt(),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
  },
  (t) => [index("connector_trigger_events_created_idx").on(t.triggerId, t.createdAt)],
);

/**
 * Every item id a trigger has seen, once (dedupe): baseline (there before "Bevakar från"), fired, or skipped
 * (filtered, loop, over_limit). Ids only, plus the event a fired item went to.
 */
export const connectorTriggerItems = pgTable(
  "connector_trigger_items",
  {
    triggerId: uuid("trigger_id")
      .notNull()
      .references(() => connectorTriggers.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    status: text("status").$type<"baseline" | "fired" | "skipped">().notNull(),
    skipReason: text("skip_reason"),
    eventId: uuid("event_id"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.triggerId, t.externalId] }), index("connector_trigger_items_created_idx").on(t.triggerId, t.createdAt)],
);

/**
 * The poll log, append-only: counts, the outcome and an error code. Never the tool's arguments or result.
 * Kept while the trigger exists.
 */
export const triggerPolls = pgTable(
  "trigger_polls",
  {
    id: id(),
    triggerId: uuid("trigger_id")
      .notNull()
      .references(() => connectorTriggers.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").notNull(),
    connectorId: uuid("connector_id").notNull(),
    tool: text("tool").notNull(),
    outcome: text("outcome").$type<ConnectorTriggerPollOutcome>().notNull(),
    manual: boolean("manual").notNull().default(false),
    seen: integer("seen").notNull().default(0),
    new: integer("new").notNull().default(0),
    fired: integer("fired").notNull().default(0),
    skipped: jsonb("skipped").$type<Record<string, number>>().notNull().default({}),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("trigger_polls_trigger_idx").on(t.triggerId, t.createdAt)],
);

/** How the hub polls a connector for one kind (the admin's generic mapping, or a preset in step 2). */
export const connectorTriggerSources = pgTable(
  "connector_trigger_sources",
  {
    id: id(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ConnectorTriggerKind>().notNull(),
    /** The server's own tool name. */
    tool: text("tool").notNull(),
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull().default({}),
    paths: jsonb("paths").$type<TriggerSourcePaths>().notNull(),
    preset: text("preset"),
    updatedBy: uuid("updated_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("connector_trigger_sources_uq").on(t.connectorId, t.kind)],
);

/** Loop guard: ids a successful connector write in one of this trigger's runs returned; such items never fire it. */
export const connectorTriggerWritten = pgTable(
  "connector_trigger_written",
  {
    triggerId: uuid("trigger_id")
      .notNull()
      .references(() => connectorTriggers.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.triggerId, t.externalId] })],
);

// ------------------------------------------------------------------ milestone 5 step A: browser and vault

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** W-07: "Tillåt alltid på den här sajten" — the bot may click/type/press keys on the domain. */
export const browserSiteRules = pgTable(
  "browser_site_rules",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("browser_site_rules_bot_domain_uq").on(t.botId, t.domain)],
);

/**
 * M8 step C (G-08): a person finished a login hand-over in this owner's browser profile, so the profile may stay
 * logged in to that site (cookies on disk). Until the owner logs out of the site or resets the browser, every bot
 * action there asks. `domain` is the site key (host without port, cut to its last two labels).
 */
export const browserStrongLogins = pgTable(
  "browser_strong_logins",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    byUserId: uuid("by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    byName: text("by_name").notNull(),
    bankId: boolean("bank_id").notNull().default(false),
    note: text("note").notNull(),
    since: ts("since").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("browser_strong_logins_owner_domain_uq").on(t.ownerId, t.domain)],
);

/** Admin: domains no browser may reach. */
export const browserBlockedDomains = pgTable("browser_blocked_domains", {
  id: id(),
  domain: text("domain").notNull().unique(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/** "Logga in åt mig" (W-04–W-06): the run is parked on it (runs.state.pending.loginId). */
export const browserLogins = pgTable(
  "browser_logins",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id").notNull(),
    toolCallId: uuid("tool_call_id"),
    url: text("url").notNull(),
    domain: text("domain").notNull(),
    reason: text("reason").notNull(),
    status: text("status").$type<BrowserLoginStatus>().notNull().default("pending"),
    expiresAt: ts("expires_at").notNull(),
    resolvedAt: ts("resolved_at"),
    createdAt: createdAt(),
  },
  (t) => [index("browser_logins_owner_status_idx").on(t.ownerId, t.status)],
);

/** Screenshots for approval cards and for the model (masked), served to the owner only. */
export const browserScreenshots = pgTable(
  "browser_screenshots",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "cascade" }),
    runId: uuid("run_id"),
    purpose: text("purpose").$type<"approval" | "model">().notNull(),
    mime: text("mime").notNull().default("image/jpeg"),
    data: bytea("data").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("browser_screenshots_owner_idx").on(t.ownerId), index("browser_screenshots_created_idx").on(t.createdAt)],
);

/** The development vault's items (A-01 dev provider): username + password only (A-05), encrypted. */
export const vaultItems = pgTable(
  "vault_items",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    site: text("site").notNull(),
    username: text("username").notNull(),
    /** AES-GCM with SECRETS_KEY; never returned by the API. */
    passwordEncrypted: text("password_encrypted").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("vault_items_owner_idx").on(t.ownerId)],
);

/** A-02: which bots may use a login (provider + login id), and whether each use is asked. */
export const vaultAccess = pgTable(
  "vault_access",
  {
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    loginId: text("login_id").notNull(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    requireApproval: boolean("require_approval").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.loginId, t.botId] })],
);

/** A-04: every use of a login. Never the password. */
export const vaultUsage = pgTable(
  "vault_usage",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    loginId: text("login_id").notNull(),
    loginTitle: text("login_title").notNull(),
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "set null" }),
    runId: uuid("run_id"),
    domain: text("domain").notNull(),
    outcome: text("outcome").$type<"filled" | "denied" | "refused">().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("vault_usage_owner_idx").on(t.ownerId, t.createdAt)],
);

// ------------------------------------------------------------------ skills (R-09, R-10, milestone 5)

/**
 * A bot's skills. A deleted skill keeps its row (deletedAt) so its versions, its runs and the
 * routines/triggers that named it still know what it was – and such a run fails instead of
 * running without it. Names are unique per bot among skills that are not deleted.
 */
export const skills = pgTable(
  "skills",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    steps: jsonb("steps").$type<string[]>().notNull(),
    requirements: jsonb("requirements").$type<string[]>().notNull(),
    askTools: jsonb("ask_tools").$type<string[]>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    version: integer("version").notNull().default(1),
    /** The owner's own grouping (a short name), null = none; not part of the versioned content. */
    group: text("group_name"),
    /** M6 (L-02): runs using it get the independent review; not part of the versioned content. */
    important: boolean("important").notNull().default(false),
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("skills_bot_idx").on(t.botId),
    uniqueIndex("skills_bot_name_uq")
      .on(t.botId, sql`lower(${t.name})`)
      .where(sql`${t.deletedAt} is null`),
  ],
);

/** Every version of a skill (L-06): a change or a restore adds one; none is ever changed. */
export const skillVersions = pgTable(
  "skill_versions",
  {
    id: id(),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    steps: jsonb("steps").$type<string[]>().notNull(),
    requirements: jsonb("requirements").$type<string[]>().notNull(),
    askTools: jsonb("ask_tools").$type<string[]>().notNull(),
    enabled: boolean("enabled").notNull(),
    change: text("change").$type<SkillVersionChange>().notNull(),
    restoredFrom: integer("restored_from"),
    author: text("author").$type<"owner" | "bot">().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("skill_versions_skill_version_uq").on(t.skillId, t.version)],
);

// ---------------------------------------------------------------- milestone 6: self-improvement

/** A bot's weekly reflection (L-04): one row per run, empty week or skip. */
export const reflections = pgTable(
  "reflections",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").$type<ReflectionStatus>().notNull(),
    skipReason: text("skip_reason").$type<ProactiveSkipReason>(),
    manual: boolean("manual").notNull().default(false),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    periodStart: ts("period_start").notNull(),
    periodEnd: ts("period_end").notNull(),
    /** The hub's gathered material, as given to the model (kept for the record; never sent to the app). */
    material: text("material"),
    /**
     * M6 step E: a run in the material read outside content; the reflection's proposals are marked with it.
     * Rows from before step E: true (they were all marked).
     */
    materialTainted: boolean("material_tainted").notNull().default(true),
    summary: text("summary"),
    createdAt: createdAt(),
    endedAt: ts("ended_at"),
  },
  (t) => [index("reflections_bot_created_idx").on(t.botId, t.createdAt)],
);

/** An improvement proposal (L-05): applied only on the owner's yes; what was applied is kept for undo (L-06). */
export const improvementProposals = pgTable(
  "improvement_proposals",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reflectionId: uuid("reflection_id").references(() => reflections.id, { onDelete: "set null" }),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    kind: text("kind").$type<ImprovementKind>().notNull(),
    title: text("title").notNull(),
    reason: text("reason").notNull(),
    runIds: jsonb("run_ids").$type<string[]>().notNull().default([]),
    /** As proposed by the bot (never changed). */
    proposed: jsonb("proposed").$type<ImprovementChange>().notNull(),
    /** As applied (the owner's edit, if any); null until accepted. */
    appliedChange: jsonb("applied_change").$type<ImprovementChange>(),
    before: jsonb("before").$type<ImprovementBefore>(),
    tainted: boolean("tainted").notNull().default(true),
    status: text("status").$type<ImprovementStatus>().notNull().default("open"),
    snoozedUntil: ts("snoozed_until"),
    dismissReason: text("dismiss_reason"),
    dedupeKey: text("dedupe_key").notNull(),
    applied: jsonb("applied").$type<ImprovementApplied>(),
    decidedAt: ts("decided_at"),
    undoneAt: ts("undone_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("improvement_proposals_bot_idx").on(t.botId, t.createdAt), index("improvement_proposals_owner_status_idx").on(t.ownerId, t.status)],
);

/** Every version of a bot's instruction (L-06): a change, a restore or an applied proposal adds one. */
export const botInstructionVersions = pgTable(
  "bot_instruction_versions",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    instructions: text("instructions"),
    change: text("change").$type<InstructionChangeKind>().notNull(),
    restoredFrom: integer("restored_from"),
    proposalId: uuid("proposal_id"),
    authorType: text("author_type").$type<"user" | "system">().notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("bot_instruction_versions_uq").on(t.botId, t.version)],
);

/** A "missing tool" proposal the owner accepted: a wish for the admins (L-05 kind 4). */
export const toolWishes = pgTable(
  "tool_wishes",
  {
    id: id(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => improvementProposals.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    why: text("why").notNull(),
    /** The owner is an admin: recorded, not put in the admins' inbox. */
    ownerIsAdmin: boolean("owner_is_admin").notNull().default(false),
    status: text("status").$type<"open" | "done" | "withdrawn">().notNull().default("open"),
    closedBy: uuid("closed_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    closedAt: ts("closed_at"),
  },
  (t) => [index("tool_wishes_status_idx").on(t.status)],
);

// ------------------------------------------------------------------ milestone 6 step B: the Slack bridge (X-01–X-09)

/** One Slack app per bot (X-02). The tokens are encrypted (lib/crypto) and never returned (G-10). */
export const slackConnections = pgTable("slack_connections", {
  id: id(),
  botId: uuid("bot_id")
    .notNull()
    .unique()
    .references(() => bots.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  appTokenEnc: text("app_token_enc").notNull(),
  botTokenEnc: text("bot_token_enc").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  status: text("status").$type<SlackConnectionStatus>().notNull().default("off"),
  statusReason: text("status_reason"),
  teamId: text("team_id"),
  teamName: text("team_name"),
  /** The app's bot user (unique: one Slack app is connected to one bot). */
  botUserId: text("bot_user_id").unique(),
  botUserName: text("bot_user_name"),
  /** Slack's bot id (B…) of the app, as on messages the app posts. */
  slackBotId: text("slack_bot_id"),
  canReadEmail: boolean("can_read_email").notNull().default(false),
  connectedAt: ts("connected_at"),
  lastEventAt: ts("last_event_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * The Slack workspace the hub creates bots' Slack apps in (one row, id "default"): an admin's app configuration
 * token and its refresh token, encrypted (G-10). The token lives 12 hours; the hub rotates it (tooling.tokens.rotate)
 * and stores the new pair before using it (the old refresh token is spent).
 */
export const slackWorkspace = pgTable("slack_workspace", {
  id: text("id").primaryKey().default("default"),
  configTokenEnc: text("config_token_enc").notNull(),
  refreshTokenEnc: text("refresh_token_enc").notNull(),
  expiresAt: ts("expires_at"),
  teamId: text("team_id"),
  teamName: text("team_name"),
  slackUserId: text("slack_user_id"),
  /** Swedish: why the token cannot be used (a rejected rotation); null when it works. */
  lastError: text("last_error"),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * A bot's Slack app created by the hub (apps.manifest.create), installed by the owner with OAuth. Kept after the
 * install so a second "Anslut" reuses it (no app litter, Tier 1 limit) and "Koppla från" can delete it in Slack.
 * The OAuth state (single use, bound to the owner and the browser session) is stored on the row.
 */
export const slackApps = pgTable("slack_apps", {
  id: id(),
  botId: uuid("bot_id")
    .notNull()
    .unique()
    .references(() => bots.id, { onDelete: "cascade" }),
  appId: text("app_id").notNull(),
  teamId: text("team_id"),
  clientId: text("client_id").notNull(),
  clientSecretEnc: text("client_secret_enc").notNull(),
  appTokenEnc: text("app_token_enc").notNull(),
  authorizeUrl: text("authorize_url").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  stateHash: text("state_hash").unique(),
  stateUserId: uuid("state_user_id").references(() => users.id, { onDelete: "cascade" }),
  stateSessionHash: text("state_session_hash"),
  stateExpiresAt: ts("state_expires_at"),
  installedAt: ts("installed_at"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A Slack conversation a bot takes part in, stored as a hub thread of type "slack" (X-09). */
export const slackThreads = pgTable(
  "slack_threads",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    channelId: text("channel_id").notNull(),
    channelName: text("channel_name"),
    isDm: boolean("is_dm").notNull().default(false),
    /** For a DM: the Slack user the bot talks with. */
    dmUserId: text("dm_user_id"),
    threadTs: text("thread_ts").notNull(),
    title: text("title").notNull(),
    /** A message to answer that arrived while a run was active (answered when the run ends). */
    pendingMessageId: uuid("pending_message_id"),
    /** The visible loop-guard line was posted since the last person wrote (X-07). */
    loopStopped: boolean("loop_stopped").notNull().default(false),
    lastMessageAt: ts("last_message_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("slack_threads_uq").on(t.botId, t.channelId, t.threadTs),
    index("slack_threads_bot_last_idx").on(t.botId, t.lastMessageAt),
    index("slack_threads_thread_idx").on(t.threadId),
  ],
);

/** Events and interactions handled once (Slack may deliver an event twice). */
export const slackEvents = pgTable(
  "slack_events",
  {
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.botId, t.key] })],
);

/** A message the bot posted that it may update later: an approval card or a request card (X-06). */
export const slackCards = pgTable(
  "slack_cards",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"approval" | "request" | "waiting">().notNull(),
    /** The approval or Slack request it shows. */
    refId: uuid("ref_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text("ts").notNull(),
    decided: boolean("decided").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("slack_cards_ref_idx").on(t.refId)],
);

/** A colleague's question the bot's ask-access says to ask the owner about first (X-05). */
export const slackRequests = pgTable(
  "slack_requests",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slackThreadId: uuid("slack_thread_id")
      .notNull()
      .references(() => slackThreads.id, { onDelete: "cascade" }),
    /** The stored message that asked. */
    messageId: uuid("message_id").notNull(),
    askerKind: text("asker_kind").$type<"person" | "bot">().notNull(),
    askerUserId: uuid("asker_user_id"),
    askerBotId: uuid("asker_bot_id"),
    askerName: text("asker_name").notNull(),
    askerOwnerName: text("asker_owner_name"),
    text: text("text").notNull(),
    status: text("status").$type<SlackRequestStatus>().notNull().default("pending"),
    runId: uuid("run_id"),
    decidedAt: ts("decided_at"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("slack_requests_owner_idx").on(t.ownerId, t.status)],
);

/**
 * A Slack bot outside Redaktionen (another system's app in the same workspace) as one of our bots knows it:
 * allowed by the bot's owner to talk with the bot, or only seen trying to (the owner was told once a day).
 */
export const slackExternalBots = pgTable(
  "slack_external_bots",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    /** The external bot's Slack bot user id (U…). */
    slackUserId: text("slack_user_id").notNull(),
    /** Its bot id (B…) when known: events may carry only that. */
    slackBotId: text("slack_bot_id"),
    name: text("name").notNull(),
    allowed: boolean("allowed").notNull().default(false),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    addedAt: ts("added_at"),
    lastSeenAt: ts("last_seen_at"),
    /** The owner was last told that it tried to talk with the bot (at most once a day). */
    notifiedAt: ts("notified_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("slack_external_bots_uq").on(t.botId, t.slackUserId)],
);

// ------------------------------------------------------------------ substitutes (G-04, milestone 8)

/**
 * An owner's substitute for approval cards: for all the owner's bots (bot_id null) or one bot. A bot's own row
 * replaces the general one for that bot. starts_at / ends_at (null: open) limit when it applies.
 */
export const approvalSubstitutes = pgTable(
  "approval_substitutes",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "cascade" }),
    substituteId: uuid("substitute_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The Stockholm days as given (YYYY-MM-DD), and the instants they mean. */
    fromDay: text("from_day"),
    toDay: text("to_day"),
    startsAt: ts("starts_at"),
    endsAt: ts("ends_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("approval_substitutes_owner_all_uq")
      .on(t.ownerId)
      .where(sql`${t.botId} is null`),
    uniqueIndex("approval_substitutes_owner_bot_uq")
      .on(t.ownerId, t.botId)
      .where(sql`${t.botId} is not null`),
    index("approval_substitutes_substitute_idx").on(t.substituteId),
  ],
);

/** Speed: one model call of a run, as measured by the hub. */
export interface RunTiming {
  kind: "classify" | "ack" | "model" | "check" | "review" | "goal" | "memory" | "read" | "research";
  /** One-based index within delegate_research. No task text in metrics. */
  part?: number;
  /** The model's display name. */
  model: string | null;
  /** When the call started (ISO). */
  at: string;
  /** The whole call, in milliseconds. */
  ms: number;
  /** Until the first text or tool-call chunk arrived; null when nothing was streamed. */
  ttftMs: number | null;
  tokensIn: number;
  /** Input tokens the provider read from its prompt cache; null when it did not say. */
  cachedIn: number | null;
  tokensOut: number;
  /** How many tool calls the turn asked for. */
  toolCalls: number;
}

/**
 * Speed: what a finished run said and fetched, word for word (RunState.turns). The next runs in the same
 * thread replay it for a while, so the bot still has the mail it just read and the provider's prompt cache
 * hits. Deleted after TRANSCRIPT_RETENTION_HOURS.
 */
export const runTranscripts = pgTable(
  "run_transcripts",
  {
    runId: uuid("run_id")
      .primaryKey()
      .references(() => runs.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    turns: jsonb("turns").$type<ChatMessage[]>().notNull(),
    /** The thread's message rows whose words are already in `turns` (the person's messages given to the run). */
    messageIds: jsonb("message_ids").$type<string[]>().notNull().default([]),
    /** The run read outside content (G-07): a run that replays it starts tainted. */
    tainted: boolean("tainted").notNull().default(false),
    /** Addresses the run had read (the leak guard's list), carried over with the replay. */
    seenUrls: jsonb("seen_urls").$type<string[]>().notNull().default([]),
    /** Rough size of `turns` in tokens (estimateMessagesTokens). */
    tokens: integer("tokens").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("run_transcripts_thread_idx").on(t.threadId, t.createdAt)],
);

/**
 * N-01: web push. One row per browser/app install that turned push on (the browser's PushSubscription).
 * The endpoint is the push service's address for that device; p256dh/auth encrypt the payload (RFC 8291).
 * A device belongs to whoever subscribed from it last (endpoint is unique).
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    /** Swedish, short: "iPhone · Safari". */
    label: text("label").notNull(),
    createdAt: createdAt(),
    lastOkAt: ts("last_ok_at"),
    /** Failed deliveries in a row (reset by a delivered one). */
    failures: integer("failures").notNull().default(0),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

/** N-01: the hub's VAPID key pair when it is not given by env (generated once; the private key encrypted, G-10). */
export const pushVapid = pgTable("push_vapid", {
  id: text("id").primaryKey().default("default"),
  publicKey: text("public_key").notNull(),
  privateKeyEnc: text("private_key_enc").notNull(),
  createdAt: createdAt(),
});
