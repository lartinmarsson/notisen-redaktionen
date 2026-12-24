import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";
import { ApprovalSchema } from "./approvals.js";
import { ModelTierSchema } from "./bots.js";
import { RunSchema, ToolCallSchema } from "./runs.js";
import { MessageFileSchema } from "./files.js";

export const SenderTypeSchema = z.enum(["user", "bot", "system"]);
export type SenderType = z.infer<typeof SenderTypeSchema>;

/**
 * streaming: the bot is still writing it; complete: done; stopped: the run was stopped
 * while writing (text is the partial text), or a queued user message was cancelled before it
 * started (its original text and attachments remain); failed: the model call failed mid-message.
 */
export const MessageStatusSchema = z.enum(["streaming", "complete", "stopped", "failed"]);
export type MessageStatus = z.infer<typeof MessageStatusSchema>;

/**
 * chat: an ordinary message. ack: the bot's short receipt in a private chat, never an answer or model context.
 * handoff: another bot handed its task to this bot (S-07); the
 * sender is that bot (`senderBotId`, may belong to a colleague), `exchangeId` points to the
 * hand-over. board_post: the owner gave this bot a post from the board (S-10); senderType is
 * "system" and `boardPostId` points to the post. Both are data from others, never instructions.
 */
/**
 * routine: the row "Rutin: namn" a routine's run starts from (senderType "system", `routineId`).
 * webhook: the row "Webhook: namn" a webhook event's run starts from (senderType "system", `webhookId`).
 */
/**
 * suggestion: the accepted suggestion a run starts from (senderType "system", `suggestionId`).
 * brief: the morning brief's row (senderType "system", `briefId`); the main bot's answer follows.
 * board_trigger: the row "Tavla: namn – rubrik" a board trigger's run starts from (`boardTriggerId`, `boardPostId`).
 * connector_trigger (M7 step C): the row "Nytt mejl: namn – 3 nya" a connector trigger's run starts from (`connectorTriggerId`).
 * bot_question: another bot asked this bot a question (ask_bot) and it has ended (answered, declined, failed):
 * a copy in the bot's own thread, so its owner sees it there and the bot has it in its history. The sender is
 * the asking bot, `exchangeId` the question (GET /exchanges/:id); the text is the short line the history shows.
 */
export const MessageKindSchema = z.enum([
  "chat",
  "ack",
  "handoff",
  "board_post",
  "routine",
  "webhook",
  "suggestion",
  "brief",
  "board_trigger",
  "connector_trigger",
  "bot_question",
]);
export type MessageKind = z.infer<typeof MessageKindSchema>;

/**
 * M6 step E: what a hub-written system row in a run is about, so the app can fold it into the answer's
 * review line instead of showing it twice. review: the independent review (remarks, not available, failed);
 * self_check: the self-check found problems and the answer is corrected.
 */
export const MessageSystemKindSchema = z.enum(["review", "self_check"]);
export type MessageSystemKind = z.infer<typeof MessageSystemKindSchema>;

/**
 * Group chats: whom a message addressed and why.
 * - mention: @Namn in the text (botIds in the order they were named);
 * - all: @alla — every member, in order;
 * - reply: a reply to that bot's message;
 * - routing: the routing model chose (at most two);
 * - routing_fallback: the routing model was unusable (or the demo model): the fixed rule chose;
 * - steer: handed to the turn that was already running;
 * - handover: a bot's reply that gave the floor to other bots with @Namn.
 */
export const AddressReasonSchema = z.enum(["mention", "all", "reply", "routing", "routing_fallback", "steer", "handover"]);
export type AddressReason = z.infer<typeof AddressReasonSchema>;
export const MessageAddressingSchema = z.object({ botIds: z.array(IdSchema), reason: AddressReasonSchema });
export type MessageAddressing = z.infer<typeof MessageAddressingSchema>;

export const FeedbackRatingSchema = z.enum(["up", "down"]);
export type FeedbackRating = z.infer<typeof FeedbackRatingSchema>;

/**
 * M6 step B (X-09): where a message in a Slack thread came from. `from`: owner (the bot's owner: their words),
 * person (another person in Redaktionen), bot (a colleague's bot), own_bot (another of the owner's bots),
 * external_bot (a bot outside Redaktionen the owner has allowed), stranger (a Slack user or bot the hub does not
 * know), self (this bot). Everything but owner and self is
 * outside content to the bot.
 */
export const SlackMessageInfoSchema = z.object({
  ts: z.string(),
  /** The Slack user (or bot user) id; null when Slack gave none. */
  slackUserId: z.string().nullable(),
  name: z.string(),
  from: z.enum(["owner", "person", "bot", "own_bot", "external_bot", "stranger", "self"]),
});
export type SlackMessageInfo = z.infer<typeof SlackMessageInfoSchema>;

/** Only the hub may attach a verified editorial decision to a report. */
export const ReportDecisionSchema = z.object({
  question: z.string().min(1),
  options: z.array(z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    detail: z.string().optional(),
    preview: z.string().regex(/^https:\/\/res\.cloudinary\.com\/notisen\/image\/upload\/[^\s?#]+$/u).optional(),
  })).min(2).max(4),
  /** Prepared locally for review. Requesting this does not settle the report. */
  draft: z.string().min(1).optional(),
  recommended: z.string().min(1).optional(),
  selected: z.string().optional(),
  result: z.string().optional(),
}).refine(({ options, selected, recommended }) =>
  new Set(options.map(({ id }) => id)).size === options.length &&
  (recommended === undefined || options.some(({ id }) => id === recommended)) &&
  (selected === undefined || options.some(({ id }) => id === selected)),
);
export type ReportDecision = z.infer<typeof ReportDecisionSchema>;

export const MessageSchema = z.object({
  id: IdSchema,
  threadId: IdSchema,
  senderType: SenderTypeSchema,
  senderUserId: IdSchema.nullable(),
  senderBotId: IdSchema.nullable(),
  reportDecision: ReportDecisionSchema.nullable().optional(),
  text: z.string(),
  replyToId: IdSchema.nullable(),
  runId: IdSchema.nullable(),
  status: MessageStatusSchema,
  kind: MessageKindSchema,
  /** kind "handoff": the hand-over; kind "bot_question": the question (GET /exchanges/:id). */
  exchangeId: IdSchema.nullable(),
  /** kind "board_post": the post (GET /board/:id). */
  boardPostId: IdSchema.nullable(),
  /** kind "routine": the routine (GET /routines/:id). */
  routineId: IdSchema.nullable(),
  /** kind "webhook": the webhook trigger (GET /webhooks/:id). */
  webhookId: IdSchema.nullable(),
  /** kind "suggestion": the suggestion (GET /suggestions/:id). */
  suggestionId: IdSchema.nullable(),
  /** kind "brief": the morning brief (GET /briefs). */
  briefId: IdSchema.nullable(),
  /** kind "board_trigger": the board trigger (GET /board-triggers/:id). */
  boardTriggerId: IdSchema.nullable(),
  /** kind "connector_trigger" (M7 step C): the connector trigger (GET /connector-triggers/:id); null or absent elsewhere. */
  connectorTriggerId: IdSchema.nullable().optional(),
  /**
   * kind "connector_trigger" (M8 step B): the exact event this row started (GET /connector-triggers/:id/events
   * lists it by id); null or absent elsewhere, and on rows from before M8.
   */
  connectorTriggerEventId: IdSchema.nullable().optional(),
  /** Group chats only: whom this message addressed and why; null elsewhere (and while routing). */
  addressing: MessageAddressingSchema.nullable(),
  /**
   * True for a user message that was handed to a run that was already active (steering),
   * rather than starting a new run. Persisted, so every tab and a reload see it.
   */
  steered: z.boolean(),
  /**
   * True for a bot's draft that the self-check found problems in (L-01): a corrected answer
   * follows in the same run, and that one is what is delivered.
   */
  superseded: z.boolean(),
  /**
   * M6 step E: a person's message marked important ("Viktigt"), or one that started a run made important by
   * an important skill. False otherwise (also for bot and system rows).
   */
  important: z.boolean(),
  /** M6 step E: set on system rows about the independent review or the self-check (see MessageSystemKind); else null. */
  systemKind: MessageSystemKindSchema.nullable(),
  /**
   * Files attached to the message (V-07): a person's upload, or a file a bot handed over with
   * share_file. Paths in the bot owner's workspace; [] when none.
   */
  files: z.array(MessageFileSchema),
  /** M6 step B: set for a message in a Slack thread (GET /slack/threads/:id); null elsewhere. */
  slack: SlackMessageInfoSchema.nullable(),
  /** The requesting user's own feedback on this message, if any. */
  feedback: z.object({ rating: FeedbackRatingSchema, comment: z.string().nullable() }).nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Message = z.infer<typeof MessageSchema>;

/** POST /bots/:id/messages */
export const SendMessageRequestSchema = z.object({
  text: z.string().trim().min(1, "Meddelandet är tomt").max(20000),
  /** Private owner DM. Start a separate task, queuing behind active work instead of steering it. */
  independent: z.boolean().optional(),
  replyToId: IdSchema.optional(),
  /**
   * Lock this message's task to a tier or a model (B-08); beats the bot's lock and the automatic
   * choice. At most one. Ignored when the message steers a run that is already active.
   */
  tier: ModelTierSchema.optional(),
  modelId: IdSchema.optional(),
  /**
   * Files to attach: paths in the sender's workspace ("/workspace/…" or relative), uploaded first
   * with PUT /workspace/file. The bot is told about them and reads them with read_file (outside
   * content: the run becomes tainted when it does).
   */
  files: z.array(z.string().min(1).max(500)).max(10).optional(),
  /**
   * M6 (L-02): an important task: the answer gets an independent review by a model from another provider.
   * When the message steers an active run, that run becomes important. Also on POST /groups/:id/messages
   * (M6 step E): the person's turns the message starts or steers are important. Stored as Message.important.
   */
  important: z.boolean().optional(),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/**
 * runId is the run that will handle the message: a new run, or the already active run
 * when the message steers it. null while queued or when blocked (paused bot, budget, emergency stop).
 * A system message explains a block. Use the queue endpoint to identify waiting private messages.
 */
export const SendMessageResponseSchema = z.object({
  message: MessageSchema,
  runId: IdSchema.nullable(),
  steered: z.boolean(),
});
export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;

/** GET /bots/:id/queued-messages — the owner's ordinary, unassigned DMs in queue order. */
export const QueuedMessagesResponseSchema = z.object({ messages: z.array(MessageSchema) });
export type QueuedMessagesResponse = z.infer<typeof QueuedMessagesResponseSchema>;
/** PATCH body or DELETE query. A stale message version, including assignment to a run, returns 409. */
export const CancelQueuedMessageQuerySchema = z.object({ expectedUpdatedAt: TimestampSchema }).strict();
export type CancelQueuedMessageQuery = z.infer<typeof CancelQueuedMessageQuerySchema>;
export const EditQueuedMessageRequestSchema = CancelQueuedMessageQuerySchema.extend({ text: SendMessageRequestSchema.shape.text });
export type EditQueuedMessageRequest = z.infer<typeof EditQueuedMessageRequestSchema>;
export const QueuedMessageResponseSchema = z.object({ message: MessageSchema });
export type QueuedMessageResponse = z.infer<typeof QueuedMessageResponseSchema>;

/**
 * GET /bots/:id/messages — a page of the thread, always oldest first. At most one of:
 * - nothing: the newest `limit` messages;
 * - `before=<messageId>`: the `limit` messages just older than that message;
 * - `after=<messageId>`: the `limit` messages just newer than that message;
 * - `around=<messageId>`: a window of `limit` messages centred on that message (e.g. a
 *   search hit), filled from the other side when one side runs out.
 * Paging is by (createdAt, id), so messages sharing a timestamp are never skipped or repeated.
 */
export const MessagesQuerySchema = z.object({
  before: IdSchema.optional(),
  after: IdSchema.optional(),
  around: IdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type MessagesQuery = z.infer<typeof MessagesQuerySchema>;

export const MessagesResponseSchema = z.object({
  messages: z.array(MessageSchema),
  /** Pass as `before` to fetch older messages; null when there are none. */
  nextBefore: IdSchema.nullable(),
  /** Pass as `after` to fetch newer messages; null when this page reaches the newest message. */
  nextAfter: IdSchema.nullable(),
  /**
   * The runs referenced by the messages on this page (message.runId), with all their tool
   * calls and approval cards, oldest first — enough to render the page's timeline without
   * further requests. The route is owner-only, like GET /runs/:id.
   */
  runs: z.array(RunSchema),
  toolCalls: z.array(ToolCallSchema),
  approvals: z.array(ApprovalSchema),
});
export type MessagesResponse = z.infer<typeof MessagesResponseSchema>;

/** GET /bots/:id/messages/search?q= — Postgres full-text search (Swedish), best match first. */
export const SearchMessagesQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type SearchMessagesQuery = z.infer<typeof SearchMessagesQuerySchema>;
export const SearchMessagesResponseSchema = z.object({ messages: z.array(MessageSchema) });
export type SearchMessagesResponse = z.infer<typeof SearchMessagesResponseSchema>;

/** POST /messages/:id/feedback — bot messages only. */
export const FeedbackRequestSchema = z.object({
  rating: FeedbackRatingSchema,
  comment: z.string().trim().max(2000).nullable().optional(),
});
export type FeedbackRequest = z.infer<typeof FeedbackRequestSchema>;
export const FeedbackResponseSchema = z.object({
  message: MessageSchema,
  /** On a new thumbs-down the bot posts a short question asking what went wrong. */
  followUp: MessageSchema.nullable(),
});
export type FeedbackResponse = z.infer<typeof FeedbackResponseSchema>;
