import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";
import { ApprovalSchema } from "./approvals.js";
import { MessageSchema } from "./messages.js";
import { RunSchema, ToolCallSchema } from "./runs.js";
import { GROUP_MAX_BOT_TURNS } from "./groups.js";

/**
 * M6 step B: the Slack bridge (X-01–X-09). One Slack app per bot (X-02), connected over Socket Mode.
 * Everything a bot does in Slack goes through the same engine and gateway as in the app.
 */

// ------------------------------------------------------------------ the connection (X-02)

/**
 * off: not connected (no tokens, or turned off); connecting: opening or reopening the socket (also after a
 * drop, with backoff); connected; error: the hub could not connect (`statusReason` says why: a rejected token,
 * a missing scope, Slack unreachable). The hub keeps retrying after network errors, not after a rejected token.
 */
export const SlackConnectionStatusSchema = z.enum(["off", "connecting", "connected", "error"]);
export type SlackConnectionStatus = z.infer<typeof SlackConnectionStatusSchema>;

/** A bot's Slack app. The tokens are stored encrypted and never returned (G-10). Owner only. */
export const SlackConnectionSchema = z.object({
  botId: IdSchema,
  status: SlackConnectionStatusSchema,
  /** Swedish: why the status is "error" (or what the last reconnect is waiting for); null otherwise. */
  statusReason: z.string().nullable(),
  /** Turned on by the owner (PATCH { enabled }). Off: the hub does not connect, the tokens are kept. */
  enabled: z.boolean(),
  hasTokens: z.boolean(),
  /** From Slack's auth.test once connected. */
  teamId: z.string().nullable(),
  teamName: z.string().nullable(),
  /** The app's bot user (what people @mention), e.g. "U07ABC". */
  botUserId: z.string().nullable(),
  /** The bot user's name in Slack. */
  botUserName: z.string().nullable(),
  /** True when the app may read people's e-mail addresses (users:read.email), used to match people. */
  canReadEmail: z.boolean(),
  connectedAt: TimestampSchema.nullable(),
  lastEventAt: TimestampSchema.nullable(),
  updatedAt: TimestampSchema,
});
export type SlackConnection = z.infer<typeof SlackConnectionSchema>;

/** GET /bots/:id/slack — null when the bot has never been connected. */
export const SlackConnectionResponseSchema = z.object({ connection: SlackConnectionSchema.nullable() });
export type SlackConnectionResponse = z.infer<typeof SlackConnectionResponseSchema>;

/**
 * PUT /bots/:id/slack — the app's two tokens (owner only). The app-level token (xapp-…, scope
 * connections:write) opens the Socket Mode connection; the bot token (xoxb-…) calls the Web API. The hub checks
 * the bot token with Slack (auth.test) before saving: 400 slack_auth_failed with Slack's reason otherwise. A
 * Slack app (bot user) already connected to another bot: 409. Saving turns the connection on.
 */
export const ConnectSlackRequestSchema = z.object({
  appToken: z
    .string()
    .trim()
    .regex(/^xapp-[A-Za-z0-9-]+$/, "App-token ska börja med xapp-"),
  botToken: z
    .string()
    .trim()
    .regex(/^xoxb-[A-Za-z0-9-]+$/, "Bot-token ska börja med xoxb-"),
});
export type ConnectSlackRequest = z.infer<typeof ConnectSlackRequestSchema>;

/** PATCH /bots/:id/slack — turn the connection off or on again (the tokens are kept). */
export const UpdateSlackConnectionRequestSchema = z.object({ enabled: z.boolean() });
export type UpdateSlackConnectionRequest = z.infer<typeof UpdateSlackConnectionRequestSchema>;
/** DELETE /bots/:id/slack — disconnects and deletes the tokens (204). The bot's Slack threads stay in the hub. */

// ------------------------------------------------------------------ one-button connection ("Anslut")

/**
 * The Slack workspace where the hub creates each bot's Slack app (admin only). An admin pastes an app configuration
 * token and its refresh token once (api.slack.com/apps → "Your App Configuration Tokens"); the hub rotates the token
 * before it expires (12 h) and keeps the new pair. The tokens are stored encrypted and never returned (G-10).
 */
export const SlackWorkspaceSchema = z.object({
  teamId: z.string().nullable(),
  teamName: z.string().nullable(),
  /** When the current configuration token expires (the hub rotates it before). */
  expiresAt: TimestampSchema.nullable(),
  /** Swedish: why the token cannot be used (Slack rejected the rotation); null when it works. */
  error: z.string().nullable(),
  updatedAt: TimestampSchema,
});
export type SlackWorkspace = z.infer<typeof SlackWorkspaceSchema>;

/** GET/PUT /admin/slack/workspace — null when none is set. DELETE removes it (204). */
export const SlackWorkspaceResponseSchema = z.object({ workspace: SlackWorkspaceSchema.nullable() });
export type SlackWorkspaceResponse = z.infer<typeof SlackWorkspaceResponseSchema>;

/** PUT /admin/slack/workspace — checked with Slack (a rotation) before saving: 400 slack_workspace_failed otherwise. */
export const SaveSlackWorkspaceRequestSchema = z.object({
  configToken: z
    .string()
    .trim()
    .regex(/^xoxe\.[A-Za-z0-9.-]+$/, "Konfigurationstoken börjar med xoxe."),
  refreshToken: z
    .string()
    .trim()
    .regex(/^xoxe-[A-Za-z0-9-]+$/, "Förnyelsetoken börjar med xoxe-"),
});
export type SaveSlackWorkspaceRequest = z.infer<typeof SaveSlackWorkspaceRequestSchema>;

/**
 * GET /bots/:id/slack/install (owner only). available: an admin has set up the workspace, so "Anslut" works.
 * appId: the bot's Slack app made by the hub (null if none); installed: the owner has allowed it in Slack.
 */
export const SlackInstallStatusSchema = z.object({
  available: z.boolean(),
  teamName: z.string().nullable(),
  appId: z.string().nullable(),
  installed: z.boolean(),
});
export type SlackInstallStatus = z.infer<typeof SlackInstallStatusSchema>;
export const SlackInstallStatusResponseSchema = z.object({ install: SlackInstallStatusSchema });
export type SlackInstallStatusResponse = z.infer<typeof SlackInstallStatusResponseSchema>;

/**
 * POST /bots/:id/slack/install (owner only): creates the bot's Slack app (or reuses the one not yet installed) and
 * returns Slack's "Allow" page. Slack sends the browser back to /slack/oauth/callback, which stores the bot token and
 * connects; the connection arrives as slack_connection.updated.
 */
export const SlackInstallResponseSchema = z.object({ authorizationUrl: z.string() });
export type SlackInstallResponse = z.infer<typeof SlackInstallResponseSchema>;

// ------------------------------------------------------------------ who is who

/**
 * A person's Slack member id (e.g. "U0123ABCD"): how the hub knows who writes in Slack. Set by the person
 * (PUT /me/slack) or an admin (PUT /admin/users/:id/slack). Without it the hub matches by e-mail when the app's
 * scopes allow it (users:read.email). One person per member id (409 otherwise).
 */
export const SlackMemberIdSchema = z
  .string()
  .trim()
  .regex(/^[UW][A-Z0-9]{2,30}$/, "Ett Slack-medlems-id ser ut som U0123ABCD");
export const SlackIdentitySchema = z.object({ userId: IdSchema, slackMemberId: z.string().nullable() });
export type SlackIdentity = z.infer<typeof SlackIdentitySchema>;
/** GET /me/slack, PUT /me/slack, GET and PUT /admin/users/:id/slack (admin) */
export const UpdateSlackIdentityRequestSchema = z.object({ slackMemberId: SlackMemberIdSchema.nullable() });
export type UpdateSlackIdentityRequest = z.infer<typeof UpdateSlackIdentityRequestSchema>;
export const SlackIdentityResponseSchema = z.object({ identity: SlackIdentitySchema });
export type SlackIdentityResponse = z.infer<typeof SlackIdentityResponseSchema>;

// ------------------------------------------------------------------ the hub's copy of Slack conversations (X-09)

/**
 * Every Slack conversation a bot takes part in is a thread of its own in the hub (one per bot and Slack
 * thread; a direct message with the bot is one conversation). Owner only: a colleague's bot's Slack threads
 * are not yours to read.
 */
/**
 * Who has written in a Slack conversation (the bot itself not included), in order of their first message.
 * kind: owner (you, the bot's owner), person (a colleague in Redaktionen), bot (another bot connected to the hub),
 * external_bot (a bot outside Redaktionen the owner has allowed), stranger (a Slack user the hub does not know,
 * e.g. a freelancer). `known` is true for owner, person and bot.
 * No e-mail addresses. A person's name is their current name in Redaktionen; a stranger's is their Slack name.
 */
export const SlackParticipantSchema = z.object({
  name: z.string(),
  kind: z.enum(["owner", "person", "bot", "external_bot", "stranger"]),
  known: z.boolean(),
  /** owner/person: the person in Redaktionen. */
  userId: IdSchema.nullable(),
  /** bot: the bot in Redaktionen. */
  botId: IdSchema.nullable(),
});
export type SlackParticipant = z.infer<typeof SlackParticipantSchema>;

export const SlackThreadSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  /** The hub thread holding the messages, runs, tool calls and approvals. */
  threadId: IdSchema,
  channelId: z.string(),
  /** "#namn" for a channel when known; null for a direct message or when Slack did not say. */
  channelName: z.string().nullable(),
  /** A direct message between a person and the bot. */
  isDm: z.boolean(),
  /** The Slack thread's root ts (a direct message outside a thread: ""). */
  threadTs: z.string(),
  /** The first message, shortened. */
  title: z.string(),
  messageCount: z.number().int(),
  lastMessageAt: TimestampSchema.nullable(),
  /** Everyone but the bot itself who wrote in the conversation (at most 20). */
  participants: z.array(SlackParticipantSchema),
  /**
   * For the owner (the only one who sees Slack threads): messages after `lastReadAt` that the owner did not write
   * themselves. Marked read with POST /slack/threads/:id/read (as POST /bots/:id/read for the bot's own thread).
   */
  unreadCount: z.number().int(),
  lastReadAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
});
export type SlackThread = z.infer<typeof SlackThreadSchema>;

/** GET /bots/:id/slack/threads?limit=&before= — newest activity first (owner only). */
export const SlackThreadsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  /** lastMessageAt of the last thread of the previous page. */
  before: TimestampSchema.optional(),
});
export type SlackThreadsQuery = z.infer<typeof SlackThreadsQuerySchema>;
export const SlackThreadsResponseSchema = z.object({ threads: z.array(SlackThreadSchema), nextBefore: TimestampSchema.nullable() });
export type SlackThreadsResponse = z.infer<typeof SlackThreadsResponseSchema>;

/**
 * POST /slack/threads/:id/read — marks the conversation read up to now (owner only). Returns the thread
 * (unreadCount 0) and sends slack_thread.updated to the owner's other sessions.
 */
export const SlackThreadResponseSchema = z.object({ thread: SlackThreadSchema });
export type SlackThreadResponse = z.infer<typeof SlackThreadResponseSchema>;

/**
 * M7 step B: GET /me/slack/unread — per bot of yours that has Slack conversations: unread messages in them (as
 * SlackThread.unreadCount, summed) and how many conversations have any. Bots with none are left out.
 * Realtime: slack_unread.updated.
 */
export const SlackUnreadSchema = z.object({ botId: IdSchema, unreadCount: z.number().int(), unreadThreads: z.number().int() });
export type SlackUnread = z.infer<typeof SlackUnreadSchema>;
export const SlackUnreadResponseSchema = z.object({ bots: z.array(SlackUnreadSchema) });
export type SlackUnreadResponse = z.infer<typeof SlackUnreadResponseSchema>;

/** GET /slack/threads/:id — the whole conversation as the hub stored it, with what the bot did (owner only). */
export const SlackThreadDetailResponseSchema = z.object({
  thread: SlackThreadSchema,
  messages: z.array(MessageSchema),
  runs: z.array(RunSchema),
  toolCalls: z.array(ToolCallSchema),
  approvals: z.array(ApprovalSchema),
});
export type SlackThreadDetailResponse = z.infer<typeof SlackThreadDetailResponseSchema>;

// ------------------------------------------------------------------ asking the owner first (X-05)

/**
 * A colleague (or a colleague's bot) asked the bot in Slack and the bot's ask-access says to ask its owner
 * first (policy "ask" without an "allow" entry, or an "ask_each" entry). The owner decides in the app
 * (POST /slack/requests/:id/decision, Väntar på dig) or with the buttons in the bot's direct message.
 */
/** cancelled (M7): closed without a decision because the owner was deactivated. */
export const SlackRequestStatusSchema = z.enum(["pending", "allowed", "denied", "expired", "cancelled"]);
export type SlackRequestStatus = z.infer<typeof SlackRequestStatusSchema>;
export const SlackRequestSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  botName: z.string(),
  slackThreadId: IdSchema,
  /** person: a colleague in Redaktionen; bot: a colleague's bot. */
  askerKind: z.enum(["person", "bot"]),
  askerName: z.string(),
  /** For a bot: its owner's name. */
  askerOwnerName: z.string().nullable(),
  channelName: z.string().nullable(),
  /** What they wrote (as data). */
  text: z.string(),
  status: SlackRequestStatusSchema,
  /** The run that answered once allowed. */
  runId: IdSchema.nullable(),
  decidedAt: TimestampSchema.nullable(),
  expiresAt: TimestampSchema,
  createdAt: TimestampSchema,
});
export type SlackRequest = z.infer<typeof SlackRequestSchema>;
export const DecideSlackRequestSchema = z.object({ decision: z.enum(["allow", "deny"]) });
export type DecideSlackRequest = z.infer<typeof DecideSlackRequestSchema>;
export const SlackRequestResponseSchema = z.object({ request: SlackRequestSchema });
export type SlackRequestResponse = z.infer<typeof SlackRequestResponseSchema>;

/** The one line a bot answers a Slack user the hub does not know (no model call). */
export const SLACK_STRANGER_LINE = "Jag svarar bara personer i Redaktionen.";
/** At most this many bot messages in a row in a Slack thread without a person writing (X-07; as in group chat). */
export const SLACK_MAX_BOT_TURNS = GROUP_MAX_BOT_TURNS;

// ------------------------------------------------------------------ external bots ("Tillåtna externa botar")

/**
 * A Slack bot outside Redaktionen (another system's app in the same workspace). By default it gets the fixed line
 * like any stranger; the bot's owner may allow it, and then the bot answers it like a colleague's bot: with the
 * owner's tools and rules, its text as data, no private tools, every write asked (S-05, S-12, G-07, X-07).
 * Owner only. `allowed: false` with `lastSeenAt`: it tried to talk with the bot (the owner was told).
 */
export const SlackExternalBotSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  slackUserId: z.string(),
  slackBotId: z.string().nullable(),
  name: z.string(),
  allowed: z.boolean(),
  /** Who allowed it (the owner's name), when. */
  addedByName: z.string().nullable(),
  addedAt: TimestampSchema.nullable(),
  lastSeenAt: TimestampSchema.nullable(),
});
export type SlackExternalBot = z.infer<typeof SlackExternalBotSchema>;

/** GET /bots/:id/slack/external-bots — allowed ones, and those seen trying lately (30 days) that are not allowed. */
export const SlackExternalBotsResponseSchema = z.object({ allowed: z.array(SlackExternalBotSchema), seen: z.array(SlackExternalBotSchema) });
export type SlackExternalBotsResponse = z.infer<typeof SlackExternalBotsResponseSchema>;

/**
 * GET /bots/:id/slack/workspace-bots — the bots in the bot's Slack workspace (users.list: bots, not deleted), without
 * Slackbot, the bot itself and Redaktionen's own bots. Needs users:read (part of the bridge's scopes).
 */
export const SlackWorkspaceBotSchema = z.object({
  slackUserId: z.string(),
  slackBotId: z.string().nullable(),
  name: z.string(),
  allowed: z.boolean(),
});
export type SlackWorkspaceBot = z.infer<typeof SlackWorkspaceBotSchema>;
export const SlackWorkspaceBotsResponseSchema = z.object({ bots: z.array(SlackWorkspaceBotSchema) });
export type SlackWorkspaceBotsResponse = z.infer<typeof SlackWorkspaceBotsResponseSchema>;

/** POST /bots/:id/slack/external-bots — allow a bot by its Slack bot user id (checked with Slack: must be a bot). */
export const AllowSlackExternalBotRequestSchema = z.object({
  slackUserId: z
    .string()
    .trim()
    .regex(/^[UW][A-Z0-9]{2,30}$/, "Ett Slack-id ser ut som U0123ABCD"),
});
export type AllowSlackExternalBotRequest = z.infer<typeof AllowSlackExternalBotRequestSchema>;
export const SlackExternalBotResponseSchema = z.object({ externalBot: SlackExternalBotSchema });
export type SlackExternalBotResponse = z.infer<typeof SlackExternalBotResponseSchema>;
/** DELETE /bots/:id/slack/external-bots/:entryId — no longer allowed (204); it gets the fixed line again. */
