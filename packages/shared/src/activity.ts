import { z } from "zod";
import { IdSchema, JsonObjectSchema, TimestampSchema } from "./common.js";

export const ActorTypeSchema = z.enum(["user", "bot", "system"]);
export type ActorType = z.infer<typeof ActorTypeSchema>;

export const ActivityEventTypeSchema = z.enum([
  "auth.login",
  "auth.logout",
  "bot.created",
  "bot.updated",
  "bot.model_changed",
  "bot.paused",
  "bot.resumed",
  "bot.archived",
  "bot.unarchived",
  "bot.deleted",
  "run.started",
  "run.finished",
  "tool.called",
  "approval.created",
  "approval.decided",
  "approval.expired",
  "approval.closed",
  "memory.created",
  "memory.replaced",
  "memory.updated",
  "memory.deleted",
  "memory.imported",
  "budget.reached",
  "emergency_stop.activated",
  "emergency_stop.cleared",
  "settings.updated",
  "provider.created",
  "provider.updated",
  "provider.deleted",
  "provider.models_synced",
  "model.created",
  "model.updated",
  "model.deleted",
]);
export type ActivityEventType = z.infer<typeof ActivityEventTypeSchema>;

/**
 * Event types added with connectors (milestone 2). Kept as a separate enum so code that maps
 * every ActivityEventType exhaustively keeps compiling; `ActivityEvent.type` accepts both.
 */
export const ConnectorActivityEventTypeSchema = z.enum([
  "connector.created",
  "connector.updated",
  "connector.deleted",
  "connector.synced",
  "connector.sync_failed",
  "connector.tool_changed",
  "connector.tool_reviewed",
  /** "Godta appens märkning": every unreviewed tool reviewed at once (payload: count, reads, writes, forbidden). */
  "connector.tools_reviewed",
  "connection.connected",
  "connection.disconnected",
  "connection.needs_auth",
  "bot.connector_access",
]);
export type ConnectorActivityEventType = z.infer<typeof ConnectorActivityEventTypeSchema>;

/** Event types added with bot-to-bot questions (milestone 3). Separate for the same reason. */
export const CollaborationActivityEventTypeSchema = z.enum([
  /** A bot asked another bot (payload: exchangeId, askerBotId, targetBotId, status). */
  "exchange.created",
  /** The recipient's owner allowed or declined a question from a colleague's bot. */
  "exchange.permission_decided",
  /** An exchange ended (payload: status, costUsd, durationMs). Logged for both bots. */
  "exchange.finished",
  /** The owner changed who may ask the bot. */
  "bot.ask_access_changed",
  /** A hand-over (exchange kind handoff) was accepted or declined by the recipient bot. */
  "exchange.handoff_answered",
  /** Board (S-10): a post was created, taken, commented, set to done, given to a bot, changed or deleted. */
  "board.post_created",
  "board.post_taken",
  "board.post_commented",
  "board.post_done",
  "board.post_assigned",
  "board.post_status_changed",
  "board.post_deleted",
  /** Tasks ("ärenden"): evidence handed in (status review); checked (payload approved, reopenCount). */
  "board.task_submitted",
  "board.task_verified",
  /** Group chats: created, changed (name, members, archived), deleted; who was chosen to answer and why. */
  "group.created",
  "group.updated",
  "group.deleted",
  "group.routed",
  /** A member was skipped (paused, budget, archived …) or bots stopped after GROUP_MAX_BOT_TURNS. */
  "group.turn_skipped",
  "group.loop_stopped",
]);
export type CollaborationActivityEventType = z.infer<typeof CollaborationActivityEventTypeSchema>;

/** Milestone 4 (proactivity): tiers, self-check, routines and webhook triggers. */
export const ProactivityActivityEventTypeSchema = z.enum([
  /** The tier's model did not answer and the fallback took over (B-07). */
  "run.fallback",
  /** The self-check ran (L-01): payload status passed | corrected | error, costUsd, escalatedTier. */
  "run.checked",
  "routine.created",
  "routine.updated",
  "routine.deleted",
  "routine.paused",
  "routine.resumed",
  /** A run was skipped (previous still active, missed while the hub was down, bot blocked). */
  "routine.run_skipped",
  /** schedule_followup / cancel_followup, or the owner removed one: payload name, dueAt. */
  "followup.created",
  "followup.deleted",
  "webhook.created",
  "webhook.updated",
  "webhook.deleted",
  "webhook.secret_rotated",
  "webhook.paused",
  "webhook.resumed",
  /** An event passed the signature check and was accepted (or skipped). */
  "webhook.received",
  /** Milestone 4 step B: scans, suggestions, notifications, the morning brief and board triggers. */
  "scan.settings_updated",
  /** A scan was due or asked for but did not start (payload reason). */
  "scan.skipped",
  /** The proactive budget ran out: scans pause until the next day (P-09). */
  "scan.budget_reached",
  "suggestion.created",
  "suggestion.accepted",
  "suggestion.dismissed",
  "suggestion.snoozed",
  "suggestion.routine",
  "suggestion_rule.created",
  "suggestion_rule.updated",
  "suggestion_rule.deleted",
  "notification.settings_updated",
  "brief.created",
  "board_trigger.created",
  "board_trigger.updated",
  "board_trigger.deleted",
  "board_trigger.paused",
  "board_trigger.resumed",
  /** A new post matched (payload: boardTriggerEventId, status, skipReason). */
  "board_trigger.matched",
  /** M7 step C: connector triggers (R-08). Payloads hold ids, counts and codes, never item content. */
  "connector_trigger.created",
  "connector_trigger.updated",
  "connector_trigger.deleted",
  "connector_trigger.paused",
  "connector_trigger.resumed",
  /** A poll whose outcome differs from the previous one, or failed (payload: pollId, outcome, errorCode, counts). */
  "connector_trigger.polled",
  /** Items fired (payload: eventIds, items, mode). */
  "connector_trigger.fired",
  "trigger_source.updated",
  "trigger_source.deleted",
  /** Milestone 5 step A: the browser and the vault. Never page content, typed text or passwords. */
  "browser.site_rule_created",
  "browser.site_rule_deleted",
  "browser.domain_blocked",
  "browser.domain_unblocked",
  "browser.login_requested",
  "browser.login_done",
  "browser.login_cancelled",
  "browser.login_expired",
  "browser.takeover_started",
  "browser.takeover_ended",
  /** M8 step C (G-08): payload domain, bankId, loginId. */
  "browser.strong_login_marked",
  /** M8 step C: "Logga ut från sajten" (payload: domain, hadMark). */
  "browser.site_logged_out",
  /** M8 step C: "Återställ webbläsaren" (payload: marks). */
  "browser.profile_reset",
  "vault.login_created",
  "vault.login_updated",
  "vault.login_deleted",
  "vault.access_changed",
  /** A-04: a bot used a login (payload: loginId, domain, outcome, runId). */
  "vault.login_used",
  /** R-09/R-10: skills (payload: skillId, name, version; used: runId, how). */
  "skill.created",
  "skill.updated",
  "skill.restored",
  "skill.deleted",
  "skill.used",
  /** allow_within: a call ran without a card because every limit held (payload: tool, toolCallId, runId, limits). */
  "tool.within_limits",
]);
export type ProactivityActivityEventType = z.infer<typeof ProactivityActivityEventTypeSchema>;
/**
 * Milestone 6 (self-improvement). Payloads hold ids and metadata only (never the proposal's or instruction's text).
 */
export const ImprovementActivityEventTypeSchema = z.enum([
  /** L-02: the independent review of an important run (payload: runId, status, remarks count, reviewer). */
  "run.reviewed",
  "reflection.settings_updated",
  "reflection.started",
  "reflection.finished",
  "reflection.empty",
  "reflection.skipped",
  "improvement.proposed",
  "improvement.accepted",
  "improvement.dismissed",
  "improvement.snoozed",
  "improvement.undone",
  "instructions.updated",
  "instructions.restored",
  "tool_wish.recorded",
  "tool_wish.closed",
  "review.settings_updated",
]);
export type ImprovementActivityEventType = z.infer<typeof ImprovementActivityEventTypeSchema>;
/**
 * M6 step B: the Slack bridge (X-01–X-09). Payloads hold ids and metadata only (Slack ids, the hub's
 * Slack thread id, who asked) — never message text or tokens.
 */
export const SlackActivityEventTypeSchema = z.enum([
  "slack.connected",
  "slack.disconnected",
  "slack.connection_failed",
  "slack.removed",
  "slack.identity_updated",
  /** A message the bot took in (payload: slackThreadId, from, answered). */
  "slack.message_received",
  /** The bot posted in Slack (payload: slackThreadId or channel, kind). */
  "slack.message_posted",
  /** A Slack user the hub does not know got the fixed line. */
  "slack.stranger",
  /** X-07: the chain of bot turns stopped. */
  "slack.loop_stopped",
  "slack.request_created",
  "slack.request_decided",
  /** X-06: a button pressed in Slack (payload: approvalId or requestId, decision, by owner or not). */
  "slack.button_pressed",
  /** X-08: delivery to a Slack channel failed (payload: channel, reason code). */
  "slack.delivery_failed",
  /** "Anslut": an admin saved or removed the Slack workspace's configuration token (payload: teamId). */
  "slack.workspace_saved",
  "slack.workspace_removed",
  /** "Anslut": the hub created the bot's Slack app (payload: appId, teamId); the owner allowed it in Slack (appId). */
  "slack.app_created",
  "slack.app_installed",
  /** An external Slack bot (another system's app) tried to talk with the bot (payload: slackUserId, notified). */
  "slack.external_bot_seen",
  /** The owner allowed an external Slack bot, or removed it (payload: slackUserId). */
  "slack.external_bot_allowed",
  "slack.external_bot_removed",
]);
export type SlackActivityEventType = z.infer<typeof SlackActivityEventTypeSchema>;
/** M7: sign-in and the people who may sign in (U-01). Payloads hold ids and metadata only — never tokens. */
export const AccountActivityEventTypeSchema = z.enum([
  /** A sign-in that was refused (unknown person, deactivated, bad token …); payload: method, reason, detail, and the e-mail when Google verified it. */
  "auth.login_refused",
  /** An admin (or the user command, or an allowed domain at first sign-in) added a person. */
  "user.created",
  /** Name, role or e-mail changed (payload: fields). */
  "user.updated",
  /** Deactivated by an admin (payload: sessionsEnded, socketsClosed, bots, permissionsClosed, approvalsClosed, slackRequestsClosed). */
  "user.deactivated",
  "user.reactivated",
]);
export type AccountActivityEventType = z.infer<typeof AccountActivityEventTypeSchema>;
/**
 * M8 step A: team management. bot.transferred (payload: fromUserId, toUserId, renamed, filesCopied, filesSkipped,
 * closed counts); substitute.* (payload: substituteId, botId, from, to; ended: reason).
 */
export const TeamActivityEventTypeSchema = z.enum([
  "bot.transferred",
  "substitute.set",
  "substitute.removed",
  "substitute.ended",
  /** M8 step B (B-14): payload sourceBotId and the counts copied. */
  "bot.duplicated",
  /** M8 step B (G-12): payload kind (bot | owner), level (warning | reached), spentUsd, limitUsd. */
  "budget.notified",
  /**
   * M9 step C (G-09): the daily retention job's one summary row. Payload: months, cutoff, deleted (per log table:
   * events, trigger_polls, vault_usage), total, summary ("rensade N poster äldre än <datum>"). Actor: system.
   */
  "retention.pruned",
]);
export type TeamActivityEventType = z.infer<typeof TeamActivityEventTypeSchema>;
/** M7 step B: GET /admin/events?group=account — sign-ins, sign-outs, refusals and people administration. */
export const ACCOUNT_EVENT_GROUP = ["auth.login", "auth.logout", ...AccountActivityEventTypeSchema.options] as const;
export type AnyActivityEventType =
  | ActivityEventType
  | AccountActivityEventType
  | TeamActivityEventType
  | ConnectorActivityEventType
  | CollaborationActivityEventType
  | ProactivityActivityEventType
  | ImprovementActivityEventType
  | SlackActivityEventType;

/** Every activity type (the union of the groups above). */
export const AnyActivityEventTypeSchema = z.union([
  ActivityEventTypeSchema,
  AccountActivityEventTypeSchema,
  TeamActivityEventTypeSchema,
  ConnectorActivityEventTypeSchema,
  CollaborationActivityEventTypeSchema,
  ProactivityActivityEventTypeSchema,
  ImprovementActivityEventTypeSchema,
  SlackActivityEventTypeSchema,
]);

/**
 * Append-only activity log entry. Payloads hold ids and metadata only —
 * never message text, memory text or tool arguments (admins can read events).
 */
export const ActivityEventSchema = z.object({
  id: IdSchema,
  createdAt: TimestampSchema,
  actorType: ActorTypeSchema,
  actorId: IdSchema.nullable(),
  type: AnyActivityEventTypeSchema,
  objectType: z.string().nullable(),
  objectId: IdSchema.nullable(),
  botId: IdSchema.nullable(),
  ownerId: IdSchema.nullable(),
  payload: JsonObjectSchema,
});
export type ActivityEvent = z.infer<typeof ActivityEventSchema>;

/**
 * GET /bots/:id/events and GET /admin/events?botId=&cursor=&limit= — newest first.
 * Page with `cursor` (opaque, from `nextCursor`): paging is by (createdAt, id), so events
 * sharing a timestamp at a page boundary are neither skipped nor repeated.
 * `before=<timestamp>` still works (events strictly older than that time) but cannot page
 * reliably through events that share a timestamp; it is ignored when `cursor` is given.
 */
export const ActivityQuerySchema = z.object({
  botId: IdSchema.optional(),
  /**
   * M7 step B (/admin/events): only these types, comma-separated (e.g. "auth.login_refused,user.created").
   * Unknown types: 400. Paging (cursor/before) is unchanged.
   */
  types: z
    .string()
    .max(4000)
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === "") return undefined;
      const list = [
        ...new Set(
          v
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      ];
      const bad = list.filter((x) => !AnyActivityEventTypeSchema.safeParse(x).success);
      if (bad.length) {
        ctx.addIssue({ code: "custom", message: `Okänd händelsetyp: ${bad.join(", ")}` });
        return z.NEVER;
      }
      return list as AnyActivityEventType[];
    }),
  /** M7 step B (/admin/events): a named group of types; "account" = sign-ins and people administration. */
  group: z.enum(["account"]).optional(),
  before: TimestampSchema.optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const ActivityResponseSchema = z.object({
  events: z.array(ActivityEventSchema),
  /** Pass as `cursor` to fetch the next (older) page; null when there are no more events. */
  nextCursor: z.string().nullable(),
});
export type ActivityResponse = z.infer<typeof ActivityResponseSchema>;
