import { z } from "zod";
import { ApprovalSchema } from "./approvals.js";
import { BoardPostSchema } from "./board.js";
import { BrowserLoginRequestSchema } from "./browser.js";
import { RoutineSchema } from "./automation.js";
import { ConnectorTriggerSchema } from "./connector-triggers.js";
import { SuggestionSchema } from "./proactive.js";
import { ImprovementProposalSchema, ToolWishSchema } from "./improvement.js";
import { IdSchema, TimestampSchema } from "./common.js";
import { MessageSchema, ReportDecisionSchema } from "./messages.js";
import { RunSchema, ToolCallSchema } from "./runs.js";
import { SlackRequestSchema } from "./slack.js";
import { SubstituteForSchema } from "./team.js";

// ---------------------------------------------------------------------------------------------
// Bot asks bot (ask_bot): exchanges

/**
 * awaiting_permission: a colleague's bot asked; the recipient's owner has a card to decide.
 * running: the recipient works on it in its own thread for the exchange.
 * answered: done, `answer` holds the reply (it may be a polite refusal with a reason, S-06).
 * declined: the recipient's owner said no (`declineReason` may say why).
 * refused: turned down at once (loop, depth, paused, policy …), see `errorCode`.
 * failed / stopped: the recipient's task failed or was stopped before answering.
 * expired: no answer within the approval TTL.
 * cancelled: the asker's task ended first (stopped, failed, emergency stop).
 */
/**
 * Hand-overs use: awaiting_permission, running (delivered or queued, not yet acknowledged —
 * "väntar"), accepted (kvitterad), declined (by the recipient's owner, errorCode ask_declined, or
 * by the recipient bot, errorCode handoff_declined; declineReason says why), completed (klar:
 * the recipient's task ended), refused, failed, stopped, expired (only while awaiting permission).
 */
export const ExchangeStatusSchema = z.enum([
  "awaiting_permission",
  "running",
  "accepted",
  "completed",
  "answered",
  "declined",
  "refused",
  "failed",
  "stopped",
  "expired",
  "cancelled",
]);
export type ExchangeStatus = z.infer<typeof ExchangeStatusSchema>;

/**
 * ask: bot asks bot and waits for the answer (ask_bot).
 * handoff: bot hands its task to another bot (hand_off, S-07) and does not wait; the recipient
 * works in its own thread with its own owner and acknowledges with handoff_accept/decline.
 */
export const ExchangeKindSchema = z.enum(["ask", "handoff"]);
export type ExchangeKind = z.infer<typeof ExchangeKindSchema>;

export const ExchangePartySchema = z.object({
  botId: IdSchema,
  botName: z.string(),
  ownerId: IdSchema,
  ownerName: z.string(),
});
export type ExchangeParty = z.infer<typeof ExchangePartySchema>;

export const HandoffDeliverySchema = z.enum(["queued", "started"]);
export type HandoffDelivery = z.infer<typeof HandoffDeliverySchema>;

/**
 * One question from a bot to another bot. The asker's owner sees this much; the recipient's
 * owner also gets `threadId`, `runId` and `chain` (null for the asker's owner, U-04).
 */
export const ExchangeSchema = z.object({
  id: IdSchema,
  kind: ExchangeKindSchema,
  asker: ExchangePartySchema,
  target: ExchangePartySchema,
  /** ask: the question. handoff: the summary. */
  question: z.string(),
  /** ask: background the asker sent along ("underlag"). handoff: null. */
  context: z.string().nullable(),
  /** handoff: what remains to be done; null for ask. */
  remaining: z.string().nullable(),
  /** handoff: the files handed over, as paths in the recipient's workspace ("/workspace/…"); [] for ask. */
  files: z.array(z.string()),
  status: ExchangeStatusSchema,
  /** The recipient's final reply when status is "answered". */
  answer: z.string().nullable(),
  /** Why the recipient's owner declined (optional), when status is "declined". */
  declineReason: z.string().nullable(),
  /** Swedish explanation when refused, failed, stopped, expired or cancelled. */
  statusMessage: z.string().nullable(),
  /** Machine-readable reason for refused/declined/failed/expired (same codes as tool calls). */
  errorCode: z.string().nullable(),
  /** Number of questions in the chain up to and including this one (1 = asked by a bot working for a person). */
  depth: z.number().int(),
  /** True when the two bots have different owners. */
  crossOwner: z.boolean(),
  /** Cost of the recipient's task (booked on the recipient bot). */
  costUsd: z.number(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  finishedAt: TimestampSchema.nullable(),
  expiresAt: TimestampSchema,
  /** Recipient's owner only. The exchange's own thread (not the owner's DM). */
  threadId: IdSchema.nullable(),
  /** Recipient's owner only. The recipient's run answering the question. */
  runId: IdSchema.nullable(),
  /** Recipient's owner only. Bot ids that asked before, oldest first (S-09). */
  chain: z.array(IdSchema).nullable(),
  /**
   * handoff only, seen by both owners: "queued" when the hand-over is delivered to the
   * recipient's thread but waits there (the thread is busy), "started" once the recipient's run
   * has started. null for ask, and for a hand-over not yet delivered (e.g. awaiting permission).
   */
  handoffDelivery: HandoffDeliverySchema.nullable(),
  /** A verified publication with a separate, unsuccessful correction. */
  publishedEdit: z.enum(["blocked", "unconfirmed"]).optional(),
});
export type Exchange = z.infer<typeof ExchangeSchema>;

/**
 * GET /exchanges/:id. The asker's owner gets `exchange` only (question, context, status,
 * answer, cost); the recipient's owner also gets `detail` with the bot's steps, tool calls and
 * approval cards. Anyone else: 404.
 */
export const ExchangeDetailSchema = z.object({
  run: RunSchema.nullable(),
  /** Messages in the exchange thread (the question as the asker bot's message, the replies). */
  messages: z.array(MessageSchema),
  toolCalls: z.array(ToolCallSchema),
  approvals: z.array(ApprovalSchema),
});
export const ExchangeResponseSchema = z.object({
  exchange: ExchangeSchema,
  detail: ExchangeDetailSchema.nullable(),
});
export type ExchangeResponse = z.infer<typeof ExchangeResponseSchema>;

/** GET /bots/:id/exchanges?direction=incoming|outgoing&limit=&before= — owner only, newest first. */
export const ExchangesQuerySchema = z.object({
  direction: z.enum(["incoming", "outgoing"]).optional(),
  kind: ExchangeKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: TimestampSchema.optional(),
});
export const ExchangesResponseSchema = z.object({
  exchanges: z.array(ExchangeSchema),
  /** Pass as `before` for the next (older) page; null when there are no more. */
  nextBefore: TimestampSchema.nullable(),
});
export type ExchangesResponse = z.infer<typeof ExchangesResponseSchema>;

/** POST /exchanges/:id/permission — the recipient's owner decides a colleague's question. */
export const ExchangePermissionDecisionSchema = z.enum(["allow_once", "allow_always", "deny"]);
export type ExchangePermissionDecision = z.infer<typeof ExchangePermissionDecisionSchema>;
export const DecideExchangePermissionRequestSchema = z.object({
  decision: ExchangePermissionDecisionSchema,
  /** deny only: sent back to the asking bot. */
  reason: z.string().trim().max(500).optional(),
});
export type DecideExchangePermissionRequest = z.infer<typeof DecideExchangePermissionRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Who may ask a bot (S-03)

/**
 * For bots of other owners (the owner's own bots may always ask):
 * ask — every question becomes a card for the owner, unless an entry says allow (default);
 * listed — only bots/people in the list; others are refused at once;
 * none — takes no questions from colleagues' bots.
 */
export const AskPolicySchema = z.enum(["ask", "listed", "none"]);
export type AskPolicy = z.infer<typeof AskPolicySchema>;

/** allow: answered without asking the owner; ask_each: a card every time. */
export const AskEntryRuleSchema = z.enum(["allow", "ask_each"]);
export type AskEntryRule = z.infer<typeof AskEntryRuleSchema>;

export const AskEntrySubjectSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bot"), botId: IdSchema }),
  /** Every bot of that person. */
  z.object({ type: z.literal("user"), userId: IdSchema }),
]);
export type AskEntrySubject = z.infer<typeof AskEntrySubjectSchema>;

export const AskEntrySchema = z.object({
  id: IdSchema,
  subject: AskEntrySubjectSchema,
  /** The bot's name (type bot) or the person's name (type user). */
  subjectName: z.string(),
  /** Type bot: the bot's owner. Type user: the person. */
  ownerName: z.string(),
  rule: AskEntryRuleSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type AskEntry = z.infer<typeof AskEntrySchema>;

/** GET/PUT /bots/:id/ask-access — owner only. A bot entry wins over a person entry. */
export const AskAccessSchema = z.object({ policy: AskPolicySchema, entries: z.array(AskEntrySchema) });
export type AskAccess = z.infer<typeof AskAccessSchema>;
export const AskAccessResponseSchema = z.object({ access: AskAccessSchema });
export type AskAccessResponse = z.infer<typeof AskAccessResponseSchema>;
export const UpdateAskPolicyRequestSchema = z.object({ policy: AskPolicySchema });
export type UpdateAskPolicyRequest = z.infer<typeof UpdateAskPolicyRequestSchema>;
/** POST /bots/:id/ask-access/entries — creates, or updates the rule of an existing entry for the subject. */
export const CreateAskEntryRequestSchema = z.object({ subject: AskEntrySubjectSchema, rule: AskEntryRuleSchema });
export type CreateAskEntryRequest = z.infer<typeof CreateAskEntryRequestSchema>;
/** PATCH /bots/:id/ask-access/entries/:entryId */
export const UpdateAskEntryRequestSchema = z.object({ rule: AskEntryRuleSchema });
export type UpdateAskEntryRequest = z.infer<typeof UpdateAskEntryRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Väntar på dig (N-03)

export const InboxItemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("report_decision"),
    botId: IdSchema,
    messageId: IdSchema,
    createdAt: TimestampSchema,
    text: z.string(),
    decision: ReportDecisionSchema,
  }),
  /**
   * An approval card for one of your bots (also those in exchanges: approval.exchangeId, and in
   * group chats: approval.groupId). `asker`: for a card in an exchange (a question or a
   * hand-over), the bot that asked and its owner; null otherwise. `group`: for a card in a group
   * chat, the group's id and name; null otherwise.
   * M8 step A (G-04): `substituteFor` is set when the card is a colleague's and you see it as their substitute
   * ("som ersättare för …"): decide with the same POST /approvals/:id/decision (never "allow_always"). Null for
   * your own cards. `group` is always null on a substitute's item (the group is the owner's).
   */
  z.object({
    kind: z.literal("approval"),
    approval: ApprovalSchema,
    asker: ExchangePartySchema.nullable(),
    group: z.object({ id: IdSchema, name: z.string() }).nullable(),
    substituteFor: SubstituteForSchema.nullable(),
  }),
  /** A colleague's bot asked one of your bots; decide with POST /exchanges/:id/permission. */
  z.object({ kind: z.literal("ask_permission"), exchange: ExchangeSchema }),
  /** A connector one or more of your bots may use needs you to sign in again. */
  z.object({
    kind: z.literal("connector_auth"),
    connectorId: IdSchema,
    connectorName: z.string(),
    statusMessage: z.string().nullable(),
    botIds: z.array(IdSchema),
  }),
  /** A routine paused after three failed runs in a row (R-05); resume it with POST /routines/:id/resume. */
  z.object({
    kind: z.literal("routine_paused"),
    routine: RoutineSchema,
    botName: z.string(),
    /** The last run's error. */
    lastError: z.string().nullable(),
  }),
  /**
   * A suggestion from one of your bots' scans (P-04): among its day's top 5 and delivered (held
   * outside your working hours unless urgent). Answer with /suggestions/:id/accept | dismiss | snooze | routine.
   */
  z.object({ kind: z.literal("suggestion"), suggestion: SuggestionSchema }),
  /** A bot waits for you to log in for it in the live view ("Logga in åt mig", W-04). */
  z.object({ kind: z.literal("browser_login"), login: BrowserLoginRequestSchema, botName: z.string() }),
  /**
   * M6 (L-05): an improvement proposal from one of your bots' reflections (open, not snoozed). Answer with
   * /improvements/:id/accept | dismiss | snooze. Show proposal.outsideContentNote before accepting.
   */
  z.object({ kind: z.literal("improvement"), proposal: ImprovementProposalSchema }),
  /** M6 (L-05): admins only: a person (not an admin) accepted a "missing tool" proposal. Close with POST /admin/tool-wishes/:id/done. */
  z.object({ kind: z.literal("tool_wish"), wish: ToolWishSchema }),
  /** M6 step B (X-05): a colleague asked one of your bots in Slack; allow or deny with POST /slack/requests/:id/decision. */
  z.object({ kind: z.literal("slack_request"), request: SlackRequestSchema }),
  /**
   * M7 step C: a connector trigger ("Nytt mejl", "Ny fil") that paused by itself — three failures in a row
   * (`trigger.pausedReason` "failures") or a tool that can no longer be polled ("not_pollable"). Never for a
   * pause the owner made. `reason` is the Swedish text to show; resume with `resume` (POST, no body), after
   * fixing what `reason` says. Gone when the trigger is resumed or deleted.
   */
  z.object({
    kind: z.literal("trigger_paused"),
    trigger: ConnectorTriggerSchema,
    botName: z.string(),
    reason: z.string(),
    resume: z.object({ method: z.literal("POST"), path: z.string() }),
  }),
  /**
   * A task ("ärende") you created, or one of your bots created, waits for your check (status review, no
   * verifier bot). Approve or reject with POST /board/:id/verify. Gone when it has been checked.
   */
  z.object({ kind: z.literal("task_review"), post: BoardPostSchema }),
]);
export type InboxItem = z.infer<typeof InboxItemSchema>;

/** GET /inbox — everything waiting for you, oldest first within each kind. */
export const InboxResponseSchema = z.object({
  items: z.array(InboxItemSchema),
  /** items.length; also pushed as inbox.updated whenever it may have changed. */
  count: z.number().int(),
});
export type InboxResponse = z.infer<typeof InboxResponseSchema>;
