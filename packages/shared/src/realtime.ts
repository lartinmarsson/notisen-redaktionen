import { z } from "zod";
import { IdSchema } from "./common.js";
import { ApprovalSchema } from "./approvals.js";
import {
  BrowserLoginRequestSchema,
  BrowserProfileSchema,
  BrowserProfileStatusSchema,
  BrowserSiteRuleSchema,
  VaultLoginSchema,
  VaultUsageSchema,
} from "./browser.js";
import { BotPublicSchema, BotSchema } from "./bots.js";
import { BoardCommentSchema, BoardPostSchema } from "./board.js";
import { ExchangeSchema } from "./collaboration.js";
import { GroupSchema } from "./groups.js";
import { ConnectionStatusSchema } from "./connectors.js";
import { MessageSchema } from "./messages.js";
import { RunSchema, ToolCallSchema } from "./runs.js";
import { SkillSchema } from "./skills.js";
import { SlackConnectionSchema, SlackRequestSchema, SlackThreadSchema } from "./slack.js";
import { AdminUserSchema } from "./users.js";
import { AdminBotSchema, SubstituteApprovalSchema, SubstituteSchema } from "./team.js";
import { ImprovementProposalSchema, ReflectionSchema, ReflectionSettingsSchema, ReviewSettingsSchema, ToolWishSchema } from "./improvement.js";
import { RoutineRunSchema, RoutineSchema, WebhookEventSchema, WebhookSchema } from "./automation.js";
import { ConnectorTriggerEventSchema, ConnectorTriggerPollSchema, ConnectorTriggerSchema } from "./connector-triggers.js";
import {
  BoardTriggerEventSchema,
  BoardTriggerSchema,
  BriefSchema,
  NotificationSchema,
  NotificationSettingsSchema,
  ScanSettingsSchema,
  SuggestionRuleSchema,
  SuggestionSchema,
} from "./proactive.js";

/**
 * Server → client events on the WebSocket at /ws (authenticated by the session cookie).
 * A user only receives events about things they may see: everything about their own bots,
 * and only `bot.public_updated` / `bot.deleted` / `system.emergency_stop` about others.
 */
export const RealtimeEventSchema = z.discriminatedUnion("type", [
  /** Sent once right after the connection is accepted. */
  z.object({ type: z.literal("hello"), userId: IdSchema }),
  /** Sent to every open socket every 25 s, so the app can tell a dead connection from a quiet one. */
  z.object({ type: z.literal("ping") }),
  z.object({ type: z.literal("message.created"), botId: IdSchema, message: MessageSchema }),
  /** A chunk of streamed bot text. Append `delta` to the message's text. */
  z.object({
    type: z.literal("message.delta"),
    botId: IdSchema,
    threadId: IdSchema,
    messageId: IdSchema,
    delta: z.string(),
  }),
  /** Final state of a message (status complete, stopped or failed, full text). */
  z.object({ type: z.literal("message.completed"), botId: IdSchema, message: MessageSchema }),
  z.object({ type: z.literal("run.updated"), botId: IdSchema, run: RunSchema }),
  z.object({ type: z.literal("tool_call.started"), botId: IdSchema, toolCall: ToolCallSchema }),
  z.object({ type: z.literal("tool_call.finished"), botId: IdSchema, toolCall: ToolCallSchema }),
  z.object({ type: z.literal("approval.created"), botId: IdSchema, approval: ApprovalSchema }),
  z.object({ type: z.literal("approval.resolved"), botId: IdSchema, approval: ApprovalSchema }),
  /** To the owner: the full bot (status, attention, settings). */
  z.object({ type: z.literal("bot.updated"), bot: BotSchema }),
  /** To everyone else: the public profile only. */
  z.object({ type: z.literal("bot.public_updated"), bot: BotPublicSchema }),
  z.object({ type: z.literal("bot.deleted"), botId: IdSchema, ownerId: IdSchema }),
  /** Memory changed; refetch GET /memory. botId is null for user-scope notes. */
  z.object({
    type: z.literal("memory.changed"),
    change: z.enum(["created", "replaced", "updated", "deleted"]),
    noteId: IdSchema,
    botId: IdSchema.nullable(),
  }),
  z.object({ type: z.literal("system.emergency_stop"), active: z.boolean() }),
  /**
   * To everyone: a connector was added, changed, (re)synced, had a tool reviewed, or was
   * deleted (deleted: true). Refetch GET /connectors (and tool lists for affected bots).
   */
  z.object({ type: z.literal("connector.changed"), connectorId: IdSchema, deleted: z.boolean() }),
  /** To the person only: their own connection status changed. */
  z.object({
    type: z.literal("connection.updated"),
    connectorId: IdSchema,
    status: ConnectionStatusSchema,
    statusMessage: z.string().nullable(),
  }),
  /**
   * An exchange (bot asks bot) changed: created, permission decided, the recipient took a
   * step, answered or ended. To the asker's owner (their view) and the recipient's owner (full
   * view); `botId` is the bot whose owner receives it (asker or recipient). The recipient's
   * steps inside the exchange are not sent as message/run/tool_call events (they are not in
   * the owner's DM); refetch GET /exchanges/:id instead.
   */
  z.object({ type: z.literal("exchange.updated"), botId: IdSchema, exchange: ExchangeSchema }),
  /**
   * Something happened inside an exchange's own thread (the recipient wrote, streamed, ran a
   * tool, its task changed). To the recipient's owner only; at most about four per second per
   * exchange. Refetch GET /exchanges/:id (its `detail`) instead of polling.
   */
  z.object({ type: z.literal("exchange.activity"), exchangeId: IdSchema, botId: IdSchema }),
  /** Your "Väntar på dig" count changed (approvals, colleagues' questions, connectors needing sign-in). */
  z.object({ type: z.literal("inbox.updated"), count: z.number().int() }),
  /** The board changed: a post was created, taken, set to done, given to a bot or edited. To everyone. */
  z.object({ type: z.literal("board.updated"), post: BoardPostSchema }),
  /** A post was deleted. To everyone. */
  z.object({ type: z.literal("board.deleted"), postId: IdSchema }),
  /** A comment was added (the post's commentCount also comes as board.updated). To everyone. */
  z.object({ type: z.literal("board.comment_created"), postId: IdSchema, comment: BoardCommentSchema }),
  /**
   * Group chats. Everything in a group's thread comes as group.* events with groupId — never as
   * message.*, run.updated, tool_call.* or approval.* (an app that keys those by botId into the
   * DM never sees a group's traffic). To the group's owner only.
   */
  z.object({ type: z.literal("group.updated"), group: GroupSchema }),
  z.object({ type: z.literal("group.deleted"), groupId: IdSchema }),
  z.object({ type: z.literal("group.message.created"), groupId: IdSchema, botId: IdSchema.nullable(), message: MessageSchema }),
  z.object({
    type: z.literal("group.message.delta"),
    groupId: IdSchema,
    botId: IdSchema,
    messageId: IdSchema,
    delta: z.string(),
  }),
  z.object({ type: z.literal("group.message.completed"), groupId: IdSchema, botId: IdSchema.nullable(), message: MessageSchema }),
  z.object({ type: z.literal("group.run.updated"), groupId: IdSchema, botId: IdSchema, run: RunSchema }),
  z.object({ type: z.literal("group.tool_call.started"), groupId: IdSchema, botId: IdSchema, toolCall: ToolCallSchema }),
  z.object({ type: z.literal("group.tool_call.finished"), groupId: IdSchema, botId: IdSchema, toolCall: ToolCallSchema }),
  z.object({ type: z.literal("group.approval.created"), groupId: IdSchema, botId: IdSchema, approval: ApprovalSchema }),
  z.object({ type: z.literal("group.approval.resolved"), groupId: IdSchema, botId: IdSchema, approval: ApprovalSchema }),
  /** Routines and webhook triggers (owner only): created or changed, deleted, and their history rows. */
  z.object({ type: z.literal("routine.updated"), botId: IdSchema, routine: RoutineSchema }),
  z.object({ type: z.literal("routine.deleted"), botId: IdSchema, routineId: IdSchema }),
  z.object({ type: z.literal("routine.run.updated"), botId: IdSchema, run: RoutineRunSchema }),
  /** The bot's follow-ups changed (booked, started or removed): fetch GET /bots/:id/followups again. */
  z.object({ type: z.literal("followups.changed"), botId: IdSchema }),
  z.object({ type: z.literal("webhook.updated"), botId: IdSchema, webhook: WebhookSchema }),
  z.object({ type: z.literal("webhook.deleted"), botId: IdSchema, webhookId: IdSchema }),
  z.object({ type: z.literal("webhook.event.updated"), botId: IdSchema, event: WebhookEventSchema }),
  /**
   * Milestone 4 step B. A scan runs in a hidden thread: its message.*, tool_call.* and approval.* events are never
   * sent. Since M5 step C its run IS sent as run.updated, with `run.trigger === "scan"` as the marker (and
   * `run.threadId` the scan's thread, not the DM): an app that keys run.updated into the DM must skip those, and
   * can use them to show "söker igenom just nu" live.
   */
  z.object({ type: z.literal("scan.updated"), botId: IdSchema, scan: ScanSettingsSchema }),
  z.object({ type: z.literal("suggestion.updated"), botId: IdSchema, suggestion: SuggestionSchema }),
  z.object({ type: z.literal("suggestion_rule.updated"), botId: IdSchema, rule: SuggestionRuleSchema }),
  z.object({ type: z.literal("suggestion_rule.deleted"), botId: IdSchema, ruleId: IdSchema }),
  /** A notification reached you (N-01); `unreadCount` is the new count. */
  z.object({ type: z.literal("notification.created"), notification: NotificationSchema, unreadCount: z.number().int() }),
  /**
   * M5 step C: your notification settings changed (personal or one bot's kinds), in this or another session.
   * Same shape as GET /notifications/settings. To you only, every session.
   */
  z.object({ type: z.literal("notification_settings.updated"), settings: NotificationSettingsSchema }),
  /** Notifications were marked read (`ids` null = all). */
  z.object({ type: z.literal("notification.read"), ids: z.array(IdSchema).nullable(), unreadCount: z.number().int() }),
  z.object({ type: z.literal("brief.updated"), brief: BriefSchema }),
  z.object({ type: z.literal("board_trigger.updated"), botId: IdSchema, trigger: BoardTriggerSchema }),
  z.object({ type: z.literal("board_trigger.deleted"), botId: IdSchema, triggerId: IdSchema }),
  z.object({ type: z.literal("board_trigger.event.updated"), botId: IdSchema, event: BoardTriggerEventSchema }),
  /** M7 step C (R-08): a connector trigger changed (created, edited, paused, polled), was deleted, or one of its events changed. Owner only. */
  z.object({ type: z.literal("connector_trigger.updated"), botId: IdSchema, trigger: ConnectorTriggerSchema }),
  z.object({ type: z.literal("connector_trigger.deleted"), botId: IdSchema, triggerId: IdSchema }),
  z.object({ type: z.literal("connector_trigger.event.updated"), botId: IdSchema, event: ConnectorTriggerEventSchema }),
  /** A poll finished (scheduled or "Kör nu"): the poll log row; `connector_trigger.updated` follows with the new state. */
  z.object({ type: z.literal("connector_trigger.polled"), botId: IdSchema, poll: ConnectorTriggerPollSchema }),
  /** Milestone 5: your browser profile changed (holder, queue, takeover, address). */
  z.object({ type: z.literal("browser.updated"), browser: BrowserProfileStatusSchema }),
  /** M8 step C (G-08): your browser profile's logged-in sites changed (a hand-over, a logout, a reset). */
  z.object({ type: z.literal("browser_profile.updated"), profile: BrowserProfileSchema }),
  /** A "Logga in åt mig" request was created or changed (also in the inbox while pending). */
  z.object({ type: z.literal("browser_login.updated"), botId: IdSchema, login: BrowserLoginRequestSchema }),
  /** A site rule was stored ("Tillåt alltid på den här sajten") or deleted. */
  z.object({ type: z.literal("browser_site_rule.updated"), botId: IdSchema, rule: BrowserSiteRuleSchema, deleted: z.boolean() }),
  /**
   * The vault (A-01–A-05), to the owner's sessions only: a login was created, changed (title, site,
   * username or password: never the password itself) or its bots' access changed. `change` says which.
   */
  z.object({ type: z.literal("vault_login.updated"), login: VaultLoginSchema, change: z.enum(["created", "updated", "access_changed"]) }),
  /** A login was deleted from the vault (owner only). */
  z.object({ type: z.literal("vault_login.deleted"), loginId: z.string() }),
  /** A bot used a login, or a use was denied or refused (owner only): the same row as GET /vault/usage. */
  z.object({ type: z.literal("vault_login.used"), usage: VaultUsageSchema }),
  /** A bot's skill was created, changed, restored or deleted (owner only), or its stats changed. */
  z.object({ type: z.literal("skill.updated"), botId: IdSchema, skill: SkillSchema, deleted: z.boolean() }),
  /** M6 (L-04): a bot's reflection settings changed (owner only). */
  z.object({ type: z.literal("reflection_settings.updated"), botId: IdSchema, settings: ReflectionSettingsSchema }),
  /** M6 (L-04): a reflection started, ended, was empty or skipped (owner only). */
  z.object({ type: z.literal("reflection.updated"), botId: IdSchema, reflection: ReflectionSchema }),
  /** M6 (L-05): a proposal was made, answered, applied or undone (owner only). */
  z.object({ type: z.literal("improvement.updated"), botId: IdSchema, proposal: ImprovementProposalSchema }),
  /** M6: a missing-tool wish was recorded or closed (to admins, and to the person who has it). */
  z.object({ type: z.literal("tool_wish.updated"), wish: ToolWishSchema }),
  /** M6 step B: a bot's Slack connection changed status (owner only). */
  z.object({ type: z.literal("slack_connection.updated"), botId: IdSchema, connection: SlackConnectionSchema.nullable() }),
  /**
   * M6 step B (X-09): a Slack thread got a message or changed (owner only). Its messages are not sent as
   * message.* events (they are not in the bot's own thread); read them with GET /slack/threads/:id, or follow
   * slack_message.created. Runs, tool calls and approvals in it are sent as usual (run.trigger "slack").
   */
  z.object({ type: z.literal("slack_thread.updated"), botId: IdSchema, thread: SlackThreadSchema }),
  /** A message was stored in a Slack thread (complete: a bot's answer is sent once finished). Owner only. */
  z.object({ type: z.literal("slack_message.created"), botId: IdSchema, slackThreadId: IdSchema, message: MessageSchema }),
  /** A colleague's Slack request was created or decided (owner only). */
  z.object({ type: z.literal("slack_request.updated"), botId: IdSchema, request: SlackRequestSchema }),
  /** M6 (L-02): your review model changed (all your sessions). */
  z.object({ type: z.literal("review_settings.updated"), settings: ReviewSettingsSchema }),
  /** M7 step B: to admins: a person was added, changed, deactivated or reactivated (as in GET /admin/users). */
  z.object({ type: z.literal("user.changed"), user: AdminUserSchema }),
  /**
   * M7 step B: to everyone: the people or their bots you can pick changed (someone added, renamed, deactivated or
   * reactivated). No data: refetch GET /users and GET /bots/colleagues.
   */
  z.object({ type: z.literal("colleagues.changed") }),
  /** M7 step B: the owner's unread Slack messages for one bot changed (as GET /me/slack/unread). */
  z.object({ type: z.literal("slack_unread.updated"), botId: IdSchema, unreadCount: z.number().int(), unreadThreads: z.number().int() }),
  /**
   * M8 step A (U-08): to everyone: an admin moved a bot from one person to another. The old owner drops it from
   * their list (they keep no access); the new owner gets `bot.updated` with the full bot; others update the owner
   * on the public profile (`bot.public_updated` follows).
   */
  z.object({ type: z.literal("bot.transferred"), botId: IdSchema, fromUserId: IdSchema, toUserId: IdSchema }),
  /** M8 step A (U-07): to admins: a bot's row in GET /admin/bots changed (moved, archived, unarchived by an admin). */
  z.object({ type: z.literal("admin_bot.updated"), bot: AdminBotSchema }),
  /** M8 step A (G-04): to the owner and the substitute: a substitute was set or changed (also when it stopped applying). */
  z.object({ type: z.literal("substitute.updated"), substitute: SubstituteSchema }),
  /** M8 step A (G-04): to the owner and the substitute: removed (by the owner, or because the substitute was deactivated). */
  z.object({ type: z.literal("substitute.deleted"), substituteId: IdSchema, ownerId: IdSchema }),
  /**
   * M8 step A (G-04): to a substitute: a card they may decide was created, or it was decided or closed (by anyone).
   * The owner gets the usual approval.created / approval.resolved; substitutes only ever get this event.
   */
  z.object({ type: z.literal("substitute_approval.updated"), item: SubstituteApprovalSchema }),
]);
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;
export type RealtimeEventType = RealtimeEvent["type"];
