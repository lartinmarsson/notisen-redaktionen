import { z } from "zod";
import { IdSchema, JsonObjectSchema, TimestampSchema } from "./common.js";
import { ActionCategorySchema, ToolClassSchema } from "./tools.js";
import { ModelTierSchema } from "./bots.js";
import { MessageFileSchema } from "./files.js";

/**
 * The self-check before delivery (L-01, B-06): passed; corrected (problems found, one correction
 * round ran a tier up — Tung stays Tung — and the corrected answer is what was delivered);
 * error (the check itself failed: the answer was delivered unchecked).
 */
export const RunSelfCheckSchema = z.object({
  status: z.enum(["passed", "corrected", "error"]),
  /** Swedish: the problems found, or why the check failed; null when it passed. */
  note: z.string().nullable(),
  /** What the review call cost (also part of the run's costUsd). */
  costUsd: z.number(),
  /** corrected: the tier and model of the correction round. */
  escalatedTier: ModelTierSchema.nullable(),
  escalatedModelName: z.string().nullable(),
});
export type RunSelfCheck = z.infer<typeof RunSelfCheckSchema>;

/**
 * M6 (L-02): the independent review of an important run, by a model from another provider that has not seen how
 * the work was done (only the task, the delivered answer and the sources it cites).
 * - pending: the reviewer is reading the answer now;
 * - approved: no remarks;
 * - remarks: remarks (a list); the bot got one correction pass (`corrected`) and the remarks stay with the answer;
 * - not_available: no reviewer from another provider is configured (or it is turned off): delivered unreviewed,
 *   `note` says why. Never reviewed by the same provider and called independent;
 * - error: the review call failed or gave nothing usable: delivered unreviewed, `note` says why.
 */
export const RunReviewStatusSchema = z.enum(["pending", "approved", "remarks", "not_available", "error"]);
export type RunReviewStatus = z.infer<typeof RunReviewStatusSchema>;

export const RunReviewSchema = z.object({
  status: RunReviewStatusSchema,
  /** The reviewer (null for not_available). */
  reviewerModelId: IdSchema.nullable(),
  reviewerModelName: z.string().nullable(),
  reviewerProviderName: z.string().nullable(),
  /** The provider of the model that wrote the reviewed answer. */
  answerProviderName: z.string().nullable(),
  /**
   * How independence was decided: "vendor" (the two models' makers differ: the rule), or "provider" (a maker was
   * unknown, so a different provider entry and address was required instead). null when no reviewer was found.
   */
  independence: z.enum(["vendor", "provider"]).nullable(),
  /** The maker of the model that wrote the answer, as compared (null: unknown). */
  answerVendor: z.string().nullable(),
  /** The reviewer's maker, as compared (null: unknown or no reviewer). */
  reviewerVendor: z.string().nullable(),
  /** Swedish remarks (status remarks); empty otherwise. */
  remarks: z.array(z.string()),
  /** True when the bot made its one correction pass after the remarks; the corrected answer is what was delivered. */
  corrected: z.boolean(),
  /** Swedish: why the review was not available or failed; null otherwise. */
  note: z.string().nullable(),
  /** What the review call cost (also part of the run's costUsd; the correction pass is in costUsd only). */
  costUsd: z.number(),
});
export type RunReview = z.infer<typeof RunReviewSchema>;

/**
 * Why a task got its tier (B-05, B-08):
 * - message_lock / routine_lock / bot_lock: locked by the message, the routine or the bot;
 * - classified: a person's message, classified by a short call on the Lätt model;
 * - classify_failed: the classification answer was unusable (or the call failed): Standard;
 * - single_model: the bot has fewer than two different models: Standard, no classification;
 * - demo_model: the classifying model is the demo model: Standard;
 * - default: the default for the kind of task (routines and triggers without a tier, a question
 *   from another bot, a hand-over, a board post, a bot's turn in a group): Standard;
 * - light_task: a light task by kind (group routing): Lätt.
 */
export const TierReasonSchema = z.enum([
  "message_lock",
  "routine_lock",
  "bot_lock",
  "classified",
  "classify_failed",
  "single_model",
  "demo_model",
  "default",
  "light_task",
  /** The owner chose Standard or Tung when accepting a suggestion (P-05). */
  "owner_choice",
]);
export type TierReason = z.infer<typeof TierReasonSchema>;

/** message: the owner wrote in the bot's thread. exchange: another bot asked (ask_bot). */
/**
 * handoff: another bot handed its task over (S-07); runs in this bot's own thread.
 * board_post: the owner gave the bot a post from the board (S-10); runs in its own thread.
 */
/**
 * message: a person's message (also a turn in a group chat started by the person).
 * group_turn: a turn in a group chat started by another bot's @Namn (no person's text: no memory writes).
 * group_routing: the short model call choosing who answers in a group (always completed; only cost).
 */
/**
 * routine: a routine's run in the bot's own thread (the owner's own text, trusted; no memory tools).
 * webhook: a webhook trigger's run in the bot's own thread (event data is untrusted; tainted).
 */
/**
 * scan: the bot's scan (P-01) in a hidden thread of its own, read-only tools, Lätt tier;
 * suggestion: the owner accepted a suggestion (P-05), in the bot's thread;
 * brief: the main bot writes the morning brief (P-08) in its thread;
 * board_trigger: a new board post matched a board trigger (R-08), in the bot's thread.
 */
export const RunTriggerSchema = z.enum([
  "message",
  "exchange",
  "handoff",
  "board_post",
  "group_turn",
  "group_routing",
  "routine",
  "webhook",
  "scan",
  "suggestion",
  "brief",
  "board_trigger",
  /** M7 step C (R-08): new mail or a new file through a connector (a connector trigger). */
  "connector_trigger",
  /** M6 (L-04): the bot's weekly reflection, in a hidden thread of its own (like a scan), Standard tier. */
  "reflection",
  /** M6 step B (X-03): a bot answering in Slack (in its Slack thread's hub thread: GET /slack/threads/:id). */
  "slack",
]);
export type RunTrigger = z.infer<typeof RunTriggerSchema>;

export const RunStatusSchema = z.enum(["queued", "running", "waiting_approval", "completed", "failed", "stopped"]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const ACTIVE_RUN_STATUSES = ["queued", "running", "waiting_approval"] as const;

export const ToolCallOutcomeSchema = z.enum([
  /** Executing right now. */
  "running",
  /** Parked until the owner decides. */
  "pending_approval",
  "ok",
  "error",
  /** The owner declined. */
  "denied",
  /** Refused by the gateway (blocked rule, disabled tool, never-allowed category, memory rule). */
  "refused",
  /** Run stopped while the tool was pending or running. */
  "aborted",
]);
export type ToolCallOutcome = z.infer<typeof ToolCallOutcomeSchema>;

/**
 * Machine-readable reason a tool call did not run or failed. Null for a call that ran fine,
 * was denied by the owner (`outcome: "denied"`) or was stopped (`outcome: "aborted"`).
 */
export const ToolCallErrorCodeSchema = z.enum([
  /** The model asked for a tool that does not exist. */
  "unknown_tool",
  /** A never-allowed category (G-06). */
  "forbidden",
  /** The owner turned the tool off for this bot. */
  "tool_disabled",
  /** The owner's rule for this bot is "block". */
  "tool_blocked",
  /** The arguments were not valid JSON. */
  "invalid_json",
  /** The arguments did not match the tool's schema. */
  "invalid_arguments",
  /** A built-in tool refused (e.g. an address it may not fetch). */
  "refused",
  /** A built-in tool failed. */
  "tool_failed",
  /** Connector: the owner must sign in again (or enter a new key). */
  "connector_needs_auth",
  /** Connector: the owner has not connected an account. */
  "connector_not_connected",
  /** Connector: turned off by an admin. */
  "connector_disabled",
  /** Connector: the bot has no access to it. */
  "connector_no_access",
  /** Connector: the bot only has read access and the tool writes. */
  "connector_read_only",
  /** Connector: the server no longer lists the tool. */
  "connector_tool_unavailable",
  /** Connector: the server could not be reached (or refused the shared credentials). */
  "connector_unreachable",
  /** Connector: no answer within MCP_TOOL_TIMEOUT_MS. */
  "connector_timeout",
  /** Connector: the connection broke during the call; whether it took effect is unknown. */
  "connector_connection_lost",
  /** Connector: the server answered with an error (isError). */
  "connector_error",
  /** ask_bot: no bot in the team directory has that name or id. */
  "ask_unknown_bot",
  /** ask_bot: the name matches several bots; the error lists them with their owners. */
  "ask_ambiguous_bot",
  /** ask_bot: a bot asked itself. */
  "ask_self",
  /** ask_bot: the recipient is already in this chain of questions (S-09). */
  "ask_loop",
  /** ask_bot: the chain would be deeper than 6 questions (S-09). */
  "ask_too_deep",
  /** ask_bot: the recipient is paused. */
  "ask_bot_paused",
  /** ask_bot: the recipient is archived. */
  "ask_bot_archived",
  /** ask_bot: the recipient has no model chosen. */
  "ask_bot_no_model",
  /** M7: ask_bot / hand_off: the recipient's owner is deactivated. */
  "ask_bot_owner_inactive",
  /** M8 step A: an open question or hand-over closed because one of the bots was moved to a new owner. */
  "ask_bot_transferred",
  /** ask_bot: the emergency stop is on. */
  "ask_emergency_stop",
  /** ask_bot: the recipient has reached its daily budget. */
  "ask_budget_exceeded",
  /** ask_bot: the recipient takes no questions from colleagues' bots (policy "none"). */
  "ask_not_accepted",
  /** ask_bot: the recipient only takes questions from listed bots/people, and the asker is not listed. */
  "ask_not_listed",
  /** ask_bot: the recipient's owner declined the question. */
  "ask_declined",
  /** ask_bot: no answer before the question expired. */
  "ask_expired",
  /** ask_bot: the recipient's task failed or was stopped before it answered. */
  "ask_failed",
  /** remember/forget in a run answering another bot: memory is only written from what a person wrote (M-04). */
  "memory_in_exchange",
  "memory_deferred",
  /** hand_off: a file path is outside the workspace, missing, not a file, or over the limits. */
  "handoff_bad_file",
  /** handoff_accept / handoff_decline outside a hand-over run, or the hand-over is no longer open. */
  "handoff_not_open",
  /** The recipient bot declined a hand-over (handoff_decline, with a reason). */
  "handoff_declined",
  /** board_*: the post does not exist (or was deleted). */
  "board_not_found",
  /** board_take / board_done: the post's status does not allow it (already taken, done …). */
  "board_conflict",
  /** A scan has read-only rights (P-02): a writing tool (or one that needs approval) is refused. */
  "scan_read_only",
  /** create_suggestion outside a scan. */
  "scan_only",
  /** team_overview: only the person's main bot has it (B-17). */
  "primary_only",
  /** Browser tools: the owner has not turned the browser on for this bot (W-02). */
  "browser_disabled",
  /** Browser tools: no Chromium on the hub, or it could not start. */
  "browser_unavailable",
  /** Browser: the address is internal/private, the hub itself, not http(s), or blocked by an admin. */
  "browser_blocked_address",
  /** Browser: another task held the profile for too long (the queue timed out). */
  "browser_busy",
  /** Browser: the ref is unknown or the page changed since it was read or approved. */
  "browser_page_changed",
  /** browser_type into a password field: only the vault fills passwords (G-06, A-03). */
  "browser_password_field",
  /** BankID is never attempted by a bot: ask the owner with browser_request_login. */
  "browser_bankid",
  /** Vault: no login for this bot and site, it is not allowed for the bot, or the site does not match. */
  "vault_not_allowed",
  /** Vault: the page has no login fields to fill. */
  "vault_no_fields",
  /** Vault: the page or the frame with the login fields is not https (only the tests' own origins are exempt). */
  "vault_insecure_page",
  /**
   * web_fetch / browser_open in a scan after outside content: the address is in no person's message
   * and in nothing the run has read, and nobody can be asked (the leak guard).
   */
  "address_unverified",
  /** use_skill: no enabled skill with that name for this bot. */
  "skill_not_found",
  /** use_skill: the run already uses another skill. */
  "skill_in_use",
  /** run_code: the code threw or did not compile (the message and line are in the result). */
  "code_failed",
  /** run_code: the code ran longer than the time limit. */
  "code_timeout",
  /** run_code: the code used more memory than the limit. */
  "code_memory_limit",
  /**
   * write_file, run_code (files it writes) and the hand-over copy: the owner's workspace would exceed
   * WORKSPACE_MAX_TOTAL_BYTES (default 1 GB, all their bots together). Nothing was written.
   */
  "workspace_full",
  /** M6: a reflection may only read and use propose_improvement (enforced in the gateway). */
  "reflection_read_only",
  /** propose_improvement outside a reflection. */
  "reflection_only",
  /** propose_improvement: refused (more than five, a repeat of a recently dismissed proposal, or an invalid change). */
  "improvement_refused",
  /**
   * M7 step B, tool search: the bot loads connector tools on demand and this one has not been found with
   * search_tools in this run (or it is not reviewed, or changed since review, and so cannot be found).
   */
  "tool_not_loaded",
  /** search_tools in a run where the bot's connector tools are all loaded (no tool search). */
  "tool_search_off",
]);
export type ToolCallErrorCode = z.infer<typeof ToolCallErrorCodeSchema>;

/**
 * run_code's structured result (V-06), on its tool call. Set once the code has run, whether it
 * succeeded or failed (error, time limit, memory limit, workspace full); null for every other tool
 * and for a run_code call that never ran (refused, denied, waiting for approval, stopped first).
 * The output can carry content from files the code read: like the rest of the tool call it is only
 * ever sent to the bot's owner.
 */
export const ToolCallCodeSchema = z.object({
  /** What the code printed with console.log (newline-terminated lines; "" when nothing). */
  output: z.string(),
  /** True when output or value was cut at the output limit. */
  truncated: z.boolean(),
  /** The last expression's value as text (strings as they are, everything else as JSON); null when undefined or on failure. */
  value: z.string().nullable(),
  /** Files the code wrote in the workspace that still exist, with their size after the run. */
  files: z.array(MessageFileSchema),
  /** The error as one line (Swedish, as the bot got it); null when the code ran fine. */
  error: z.string().nullable(),
  /** The code's line the error was on, when known. */
  errorLine: z.number().int().nullable(),
  /** "error", "timeout", "memory" or "workspace_full" when error is set; null otherwise. */
  errorKind: z.enum(["error", "timeout", "memory", "workspace_full"]).nullable(),
  /** Time the code ran, in ms (the tool call's durationMs also counts setup). */
  ms: z.number().int(),
});
export type ToolCallCode = z.infer<typeof ToolCallCodeSchema>;

/** M7 step B: one tool a search_tools call found, as the model saw it. */
export const ToolCallSearchHitSchema = z.object({
  /** The model-facing name (what the model can call next). */
  name: z.string(),
  connectorName: z.string(),
  /** The tool's title from the server, or null. */
  title: z.string().nullable(),
  /** False for a tool no admin has reviewed, or one changed since review (it asks the owner). */
  reviewed: z.boolean(),
});
export type ToolCallSearchHit = z.infer<typeof ToolCallSearchHitSchema>;

/** M7 step B: what a search_tools call found, in the order the model saw it (empty when nothing matched). */
export const ToolCallSearchSchema = z.object({ hits: z.array(ToolCallSearchHitSchema) });
export type ToolCallSearch = z.infer<typeof ToolCallSearchSchema>;

export const ToolCallSchema = z.object({
  id: IdSchema,
  runId: IdSchema,
  botId: IdSchema,
  tool: z.string(),
  toolClass: ToolClassSchema,
  categories: z.array(ActionCategorySchema),
  /** Arguments as called; values that look like secrets are replaced by "[dold]". */
  arguments: JsonObjectSchema,
  outcome: ToolCallOutcomeSchema,
  error: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  approvalId: IdSchema.nullable(),
  /** Machine-readable reason for `error` (see ToolCallErrorCodeSchema). */
  errorCode: ToolCallErrorCodeSchema.nullable(),
  /** Set for connector tools. */
  connectorId: IdSchema.nullable(),
  /** The connector's name at the time of the call (kept if the connector is deleted). */
  connectorName: z.string().nullable(),
  /** ask_bot and hand_off calls: the exchange (GET /exchanges/:id); null for every other tool. */
  exchangeId: IdSchema.nullable(),
  /** run_code: the structured result (see ToolCallCodeSchema); null for every other tool. */
  code: ToolCallCodeSchema.nullable(),
  /** M7 step B, search_tools only: the hits the model saw; null (or absent) for every other tool and for a refused search. */
  search: ToolCallSearchSchema.nullable().optional(),
  createdAt: TimestampSchema,
  finishedAt: TimestampSchema.nullable(),
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

/** Speed: one model call of a run as the hub measured it (milliseconds; tokens as the provider reported them). */
export const RunTimingSchema = z.object({
  kind: z.enum(["classify", "ack", "model", "check", "review", "goal", "memory", "read", "research"]),
  part: z.number().int().positive().optional(),
  /** The model's display name. */
  model: z.string().nullable(),
  /** When the call started. */
  at: TimestampSchema,
  ms: z.number(),
  /** Until the first text or tool-call chunk arrived; null when nothing was streamed. */
  ttftMs: z.number().nullable(),
  tokensIn: z.number(),
  /** Input tokens read from the provider's prompt cache; null when it did not say. */
  cachedIn: z.number().nullable(),
  tokensOut: z.number(),
  /** How many tool calls the turn asked for. */
  toolCalls: z.number().int(),
});
export type RunTiming = z.infer<typeof RunTimingSchema>;

export const RunSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  threadId: IdSchema,
  trigger: RunTriggerSchema,
  triggerMessageId: IdSchema.nullable(),
  status: RunStatusSchema,
  /**
   * trigger "exchange": the exchange this run answers (it runs in the exchange's own thread).
   * trigger "handoff": the hand-over this run works on (in the bot's own thread).
   */
  exchangeId: IdSchema.nullable(),
  /** trigger "board_post": the board post the owner gave the bot. */
  boardPostId: IdSchema.nullable(),
  /** Set for runs in a group chat (GET /groups/:id). */
  groupId: IdSchema.nullable(),
  /** trigger "routine": the routine (GET /routines/:id) and its history row. */
  routineId: IdSchema.nullable(),
  routineRunId: IdSchema.nullable(),
  /** trigger "webhook": the trigger (GET /webhooks/:id) and the event. */
  webhookId: IdSchema.nullable(),
  webhookEventId: IdSchema.nullable(),
  /** trigger "suggestion": the accepted suggestion (GET /suggestions/:id). */
  suggestionId: IdSchema.nullable(),
  /** trigger "brief": the morning brief being written. */
  briefId: IdSchema.nullable(),
  /** trigger "board_trigger": the trigger (GET /board-triggers/:id) and its event. */
  boardTriggerId: IdSchema.nullable(),
  boardTriggerEventId: IdSchema.nullable(),
  /** trigger "connector_trigger" (M7 step C): the trigger (GET /connector-triggers/:id) and its event; null or absent elsewhere. */
  connectorTriggerId: IdSchema.nullable().optional(),
  connectorTriggerEventId: IdSchema.nullable().optional(),
  /** Started with "Kör nu": a scan, a morning brief, a weekly reflection or (M6 step C) a routine. */
  manual: z.boolean(),
  /**
   * The skill the run uses (R-10): attached from the start (POST /bots/:id/skills/:id/run, a
   * routine's or trigger's skill) or by the bot with use_skill. The version is the one used.
   */
  skillId: IdSchema.nullable(),
  skillName: z.string().nullable(),
  skillVersion: z.number().int().nullable(),
  /**
   * Set while the run is parked waiting for another bot's answer (ask_bot). The status is then
   * "waiting_approval" (parked) and statusLine says who it waits for ("Väntar på Sälj").
   */
  waitingForExchangeId: IdSchema.nullable(),
  /** Short Swedish status line, e.g. "Hämtar sidan …". */
  statusLine: z.string().nullable(),
  /** Swedish error text when status is "failed". */
  error: z.string().nullable(),
  /** The model the task runs on now (the fallback's, once one was used). */
  modelId: IdSchema.nullable(),
  modelName: z.string().nullable(),
  /**
   * The task's tier and why (B-05). null for runs from before tiers existed, and for a task
   * locked to a model that is none of the bot's tiers.
   */
  tier: ModelTierSchema.nullable(),
  tierReason: TierReasonSchema.nullable(),
  /** Swedish one-line explanation of the choice, e.g. "Klassad som planering eller analys". */
  tierNote: z.string().nullable(),
  /**
   * Set when the tier's model did not answer and the fallback took over (B-07): the model that
   * failed. A system row in the thread says the same.
   */
  fallbackFromModelName: z.string().nullable(),
  /**
   * M7 step B: how the run's latest model call got the bot's connector tools — "all" (every schema) or
   * "search" (search_tools, then the tools found). null before the first model call and for runs from before.
   * Optional: missing from older hubs.
   */
  toolLoading: z.enum(["all", "search"]).nullable().optional(),
  /**
   * Speed: each measured model call of the run, in order (see RunTimingSchema). null on runs from before
   * it was measured. Optional: missing from older hubs.
   */
  timings: z.array(RunTimingSchema).nullable().optional(),
  /** The self-check's outcome (null when none ran: off for this bot or kind of task, or not yet). */
  selfCheck: RunSelfCheckSchema.nullable(),
  /**
   * M5 step C: the tier that produced the delivered answer: the correction round's tier when the self-check
   * corrected the answer (selfCheck.status "corrected"), otherwise `tier`. null when `tier` is null.
   */
  answerTier: ModelTierSchema.nullable(),
  /**
   * M6 (L-02): marked important when started (the message's `important`, an important routine or skill, or a skill
   * marked important that the run attached). Only important runs get the independent review.
   */
  important: z.boolean(),
  /** M6 (L-02): the independent review; null when none applies (not important, or not reached yet). */
  review: RunReviewSchema.nullable(),
  /** trigger "reflection": the reflection (GET /bots/:id/reflections). */
  reflectionId: IdSchema.nullable(),
  /** trigger "slack": the Slack thread (GET /slack/threads/:id). */
  slackThreadId: IdSchema.nullable(),
  steps: z.number().int(),
  tokensIn: z.number().int(),
  tokensOut: z.number().int(),
  costUsd: z.number(),
  /** True when the provider did not report usage and tokens were estimated. */
  costEstimated: z.boolean(),
  startedAt: TimestampSchema.nullable(),
  endedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  /**
   * Moves forward on every change to the run, strictly increasing at millisecond resolution.
   * A copy with an older updatedAt than one already held is stale and can be discarded.
   */
  updatedAt: TimestampSchema,
});
export type Run = z.infer<typeof RunSchema>;

/** GET /bots/:id/runs?limit= */
export const RunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  summary: z.literal("1").optional(),
});
export const RunsResponseSchema = z.object({ runs: z.array(RunSchema) });
export type RunsResponse = z.infer<typeof RunsResponseSchema>;

/** GET /runs/:id */
export const RunDetailResponseSchema = z.object({
  run: RunSchema,
  toolCalls: z.array(ToolCallSchema),
  // Only for the owner's detail view. Older hubs omit this field.
  approvalTimes: z.array(z.object({
    id: IdSchema,
    createdAt: TimestampSchema,
    decidedAt: TimestampSchema.nullable(),
  })).optional(),
});
export type RunDetailResponse = z.infer<typeof RunDetailResponseSchema>;

/** POST /runs/:id/stop */
export const StopRunResponseSchema = z.object({ run: RunSchema });
export type StopRunResponse = z.infer<typeof StopRunResponseSchema>;
