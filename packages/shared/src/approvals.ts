import { z } from "zod";
import { IdSchema, JsonObjectSchema, TimestampSchema } from "./common.js";
import { BrowserApprovalSchema } from "./browser.js";
import { ActionCategorySchema } from "./tools.js";

export const ApprovalStatusSchema = z.enum([
  "pending",
  "allowed_once",
  "allowed_always",
  "denied",
  "expired",
  /** The run was stopped (by the owner, emergency stop or budget) before a decision. */
  "cancelled",
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

/**
 * Why the approval was asked for. rule: the bot's rule for the tool says ask.
 * external_content: the run has read content from outside (web page, file) and wants to
 * write memory — always asked, whatever the rule, and "allow always" stores no rule.
 */
/**
 * asked_by_other: the run answers a question from a bot with another owner (ask_bot), and the
 * tool has an approval category — always asked, whatever the rule, and "allow always" stores
 * no rule (S-12).
 */
/**
 * confirm: a tool that only ever proposes (propose_routine): always a card, whatever the rule, and
 * "allow always" acts as "allow once" and stores no rule — a bot never schedules work without a yes.
 */
/**
 * skill (milestone 5): the run uses a skill whose askTools lists this tool – it asks every call,
 * whatever the rule; "allow always" covers this call only.
 */
/**
 * Why the card was made. M8 step B (G-08) adds strong_login: someone logged in through a hand-over in the
 * owner's browser (BankID or another strong login), so every browser action asks until that browser session
 * ends, even on an allowed site; "allow always" then counts once.
 */
/**
 * choice: ask_owner, a question with 2–4 answers as buttons (approval.choice). Decided with allow_once and
 * `choice` (the answer's index), or deny; never "allow always", never edited arguments.
 */
export const ApprovalReasonSchema = z.enum(["rule", "external_content", "asked_by_other", "confirm", "skill", "strong_login", "choice"]);
export type ApprovalReason = z.infer<typeof ApprovalReasonSchema>;

/**
 * A choice card (reason "choice"): the question, its background and one button per answer. An answer with
 * `tool` runs that call once when chosen, exactly with the arguments the bot gave (`action` says what it does).
 */
export const ApprovalChoiceSchema = z.object({
  question: z.string(),
  background: z.string().nullable(),
  alternatives: z.array(
    z.object({
      text: z.string(),
      tool: z.string().nullable(),
      /** What the call does, in Swedish (the tool's own description of it); null without a tool. */
      action: z.string().nullable(),
    }),
  ),
  /** The index of the answer chosen; null until then (and when the card was denied or closed). */
  chosen: z.number().int().nullable(),
});
export type ApprovalChoice = z.infer<typeof ApprovalChoiceSchema>;

export const ApprovalDecisionSchema = z.enum(["allow_once", "allow_always", "deny"]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

/**
 * M7 step A2: the card came from a Slack conversation (a run started in Slack). Enough to say
 * "Från Slack · #kanal" and link to GET /slack/threads/:slackThreadId without another fetch.
 */
export const ApprovalSlackSchema = z.object({
  slackThreadId: IdSchema,
  /** "#namn"; null for a direct message or when Slack did not say. */
  channelName: z.string().nullable(),
  isDm: z.boolean(),
});
export type ApprovalSlack = z.infer<typeof ApprovalSlackSchema>;

export const ApprovalSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  runId: IdSchema,
  threadId: IdSchema,
  tool: z.string(),
  /** The server's display title for a connector tool, if it gives one; null otherwise. */
  title: z.string().nullable(),
  categories: z.array(ActionCategorySchema),
  /** Swedish, human-readable: exactly what will happen. */
  summary: z.string(),
  /** Set when the run answers another bot's question: the exchange (GET /exchanges/:id). */
  exchangeId: IdSchema.nullable(),
  /** Set when the card comes from a turn in a group chat: link to the group, not the DM. */
  groupId: IdSchema.nullable(),
  /** Set when the tool comes from a connector: the card names it. */
  connectorId: IdSchema.nullable(),
  connectorName: z.string().nullable(),
  /**
   * True when the connector tool is reviewed and its server says it stays inside the app
   * (openWorldHint false): the card says "Ändrar i <app>" instead of "Skickar något utanför
   * Redaktionen". The category is unchanged. Optional for cards made before it existed.
   */
  connectorInternal: z.boolean().optional(),
  reason: ApprovalReasonSchema,
  /** The exact arguments the bot asked to run the tool with. */
  arguments: JsonObjectSchema,
  /** The arguments the owner edited before allowing, if any. These are what executed. */
  editedArguments: JsonObjectSchema.nullable(),
  /** ask_owner's question and answers (reason "choice"); null for every other card. */
  choice: ApprovalChoiceSchema.nullable(),
  status: ApprovalStatusSchema,
  /**
   * Browser and vault cards (milestone 5): what exactly will happen on which page, with a
   * screenshot. For click/type/key, "allow always" stores a site rule (bot + domain), not a tool rule.
   */
  browser: BrowserApprovalSchema.nullable(),
  /** Why the approval closed, in Swedish (e.g. closed by a new message). */
  resolutionNote: z.string().nullable(),
  /**
   * M6 step C: true when the card closed without a decision because a new message was written in the
   * thread (status "cancelled"). Not a refusal: the bot was told nothing was done and that it can be
   * taken up again. False for every other card (a "cancelled" card with false: the run was stopped).
   */
  closedByMessage: z.boolean(),
  /** Set when the card comes from a Slack conversation; null otherwise (and for cards made before M7 step A2). */
  slack: ApprovalSlackSchema.nullable(),
  decidedBy: IdSchema.nullable(),
  /** M8 step A: the name of who decided (kept as it was then); null while undecided or closed by the system. */
  decidedByName: z.string().nullable(),
  /** M8 step A (G-04): decided by the owner's substitute, not the owner. */
  decidedAsSubstitute: z.boolean(),
  decidedAt: TimestampSchema.nullable(),
  expiresAt: TimestampSchema,
  createdAt: TimestampSchema,
});
export type Approval = z.infer<typeof ApprovalSchema>;

/** GET /approvals?status=pending&botId= — the logged-in user's own approvals. */
export const ApprovalsQuerySchema = z.object({
  status: ApprovalStatusSchema.optional(),
  botId: IdSchema.optional(),
});
export const ApprovalsResponseSchema = z.object({ approvals: z.array(ApprovalSchema) });
export type ApprovalsResponse = z.infer<typeof ApprovalsResponseSchema>;
export const ApprovalResponseSchema = z.object({ approval: ApprovalSchema });
export type ApprovalResponse = z.infer<typeof ApprovalResponseSchema>;

/**
 * POST /approvals/:id/decision — only the bot's owner.
 * `arguments` (allow_once / allow_always only) replaces the arguments; it is validated
 * against the tool's schema and is what gets executed. Not on a choice card.
 * `choice` (choice cards only, with allow_once): the index of the answer chosen.
 */
export const DecideApprovalRequestSchema = z.object({
  decision: ApprovalDecisionSchema,
  arguments: JsonObjectSchema.optional(),
  choice: z.number().int().min(0).max(3).optional(),
});
export type DecideApprovalRequest = z.infer<typeof DecideApprovalRequestSchema>;
