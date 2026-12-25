import type { ActionCategory, BrowserApproval, ToolCallCode, ToolCallErrorCode, ToolCallSearch, ToolClass, ToolRule } from "@redaktionen/shared";
import type { z } from "zod";
import type { AppContext } from "../context.js";
import type { ExchangeRunContext } from "../engine/state.js";
import type { SkillSnapshot } from "../skills/service.js";
import type { ResearchRunner } from "../engine/research.js";
import type { WebReads } from "./web-reads.js";

export type SourceReader = "hub" | "riks" | "gmail";

/** Which run the tools are offered for (the gateway's filters; see ToolGateway.specsForBot). */
export interface SpecOpts {
  exchange?: boolean;
  memoryBlocked?: boolean;
  handoff?: boolean;
  scan?: boolean;
  reflection?: boolean;
  noTools?: boolean;
  crossOwner?: boolean;
  /** R5: the owner's own task in the bot's thread: delegate_research is offered. */
  research?: boolean;
  /** Owner DM concerning model selection. Only a hint for offering schemas. */
  modelSettings?: boolean;
  /** R5: a part of delegate_research: only tools that never need a card (ToolGateway.partAllows). */
  researchPart?: boolean;
}

export interface ToolContext {
  /** Private engine check. The result is reduced to a status before reaching chat. */
  relayStatusRead?: boolean;
  /** Private, pinned case reconciliation. Never include these pages in model turns. */
  caseRead?: boolean;
  /** Smaller web results only while running a server-selected news assignment. */
  newsDiscovery?: boolean;
  collect?: boolean;
  webReads?: WebReads;
  app: AppContext;
  botId: string;
  ownerId: string;
  runId: string;
  threadId: string;
  /** The latest message a person wrote in this run; null if the run was not started by a person. */
  humanSourceMessageId: string | null;
  signal: AbortSignal;
  /** Outside content has entered the run (what the tool writes is marked as such). */
  tainted: boolean;
  /** Set when the run answers another bot or handles a hand-over. */
  exchange: ExchangeRunContext | null;
  /** Set when the call runs after the owner allowed it on a card: what the card showed. */
  approval: { id: string; browser: BrowserApproval | null } | null;
  /** Browser: the call needed no card because a site rule covers this domain (re-checked before acting). */
  siteRuleDomain: string | null;
  /** R-10: the skill the run uses, if any. */
  skill: SkillSnapshot | null;
  /** M7 step B: the run's filters, so search_tools searches exactly the connector tools the run may use. */
  specOpts?: SpecOpts;
  /** R5: runs delegate_research's parts (the engine sets it only in the owner's own tasks in the bot's thread). */
  research?: ResearchRunner | null;
}

/** A tool result with images (browser_screenshot): ids of stored screenshots. */
export interface ToolOutput {
  text: string;
  imageIds: string[];
  /** Server-only identity extracted by a reviewed Riks connector before truncating its JSON. */
  articleReceipt?: NonNullable<ReturnType<typeof import("./editorial.js").editorialReceipt>>;
  /** delegate_research only. Links found by the gateway and cited by the same part. */
  sourceLinks?: string[];
  /** use_skill: the run uses this skill from now on (the engine attaches it). */
  skill?: SkillSnapshot;
  /** The result carries outside content although the tool does not always (run_code that read a file). */
  external?: boolean;
  /** run_code: the structured result, stored on the tool call (owner only). */
  codeResult?: ToolCallCode;
  /** M7 step B, search_tools: connector tools (model names) the run may call from now on. */
  foundTools?: string[];
  /** M7 step B, search_tools: the hits as the model saw them, stored on the tool call. */
  search?: ToolCallSearch;
}

/** approvalPolicy's answer: allow (a site rule covers it), ask (always a card), rule (the bot's rule decides). */
export interface ApprovalPolicy {
  mode: "allow" | "ask" | "rule";
  /** allow: the domain the site rule covers. */
  domain?: string;
  /** ask: why, when not a plain confirm (G-08: strong_login), and the card's first line. */
  reason?: "strong_login";
  note?: string;
}

/** Browser / vault hooks (milestone 5), shared by defineTool and the registry. */
interface BrowserHooks<A> {
  /** Needs the owner to have turned the browser on for the bot (W-02); not offered otherwise. */
  browser?: boolean;
  /** Decides per call before the rule (site rules, per-login approval). May throw ToolError/ToolRefusal. */
  approvalPolicy?(args: A, ctx: ToolContext): Promise<ApprovalPolicy>;
  /** The card's text and browser details (URL, target, screenshot). May throw ToolError/ToolRefusal. */
  prepareApproval?(args: A, ctx: ToolContext): Promise<{ summary: string; browser: BrowserApproval }>;
  /**
   * browser_request_login: the gateway does not call `execute` but creates a login request and
   * parks the run until the owner presses Klar, cancels, or it expires.
   */
  startsLogin?(args: A, ctx: ToolContext): Promise<{ url: string; domain: string; reason: string }>;
}

type ArgsSchema = z.ZodType<Record<string, unknown>>;

export interface ToolDefinition<S extends ArgsSchema> extends BrowserHooks<z.infer<S>> {
  name: string;
  /** Swedish; shown to the model and in the tool list. */
  description: string;
  schema: S;
  toolClass: ToolClass;
  categories: ActionCategory[];
  /**
   * True if the tool returns content from outside the system (web pages, files, mail …).
   * Once such a tool has returned in a run, the run is tainted (see writesMemory).
   */
  returnsExternalContent?: boolean;
  /** Model-derived writes in a tainted run need approval. Owner-only directives are rebuilt from scratch. */
  writesMemory?: boolean;
  /** Short Swedish status line while the tool runs, e.g. "Hämtar sidan …". */
  statusLine(args: z.infer<S>): string;
  /** Swedish, human-readable summary of exactly what will happen (approval card). */
  summarize(args: z.infer<S>): string;
  /** Optional richer approval text that may look things up (e.g. the note to be forgotten). */
  describeForApproval?(args: z.infer<S>, ctx: ToolContext): Promise<string>;
  /** Returns the text given back to the model. Throw ToolError / ToolRefusal to fail. */
  execute(args: z.infer<S>, ctx: ToolContext): Promise<string | ToolOutput>;
  /**
   * The tool only proposes; the owner always confirms on a card (reason "confirm"), whatever the
   * rule, and "allow always" stores no rule (propose_routine).
   */
  alwaysAsk?: boolean;
  /** Checked before a card is made: a Swedish problem goes straight back to the model (no card). */
  precheck?(args: z.infer<S>, ctx: ToolContext): Promise<string | null>;
  /** Overrides the default rule derived from class and categories. */
  defaultRule?: ToolRule;
  /** The rules the owner may store (default: all). A stored rule outside this list counts as the default. */
  allowedRules?: ToolRule[];
  /**
   * The argument holding an address the tool opens (web_fetch, browser_open). In a tainted run the
   * address must have been seen (a person's message, or content the run read); otherwise it asks.
   */
  addressArg?: string;
  /** Links in the tool's result count as read by the run (web pages; not files or posts the bot can write). */
  yieldsLinks?: boolean;
  /** Never in a scan (use_skill). */
  notInScan?: boolean;
  /** Exclude model configuration tools from ordinary conversation. */
  onlyInModelSettings?: boolean;
  /** Not offered, and refused, when the run answers or works for another owner's bot (propose_skill). */
  notForOtherOwners?: boolean;
  /**
   * U-04: reads the owner's private stores (conversations, workspace). Not offered, and refused, while the run
   * answers someone else's owner (a colleague's bot asks, a colleague in Slack): what it read would go back to them.
   * A hand-over is worked on for the owner, in the owner's thread, so it keeps these (the hand-over's files are there).
   */
  ownerPrivate?: boolean;
  /** create_image: offered only while an admin has chosen an image model (settings.imageModelId). */
  needsImageModel?: boolean;
  /** web_search: offered only while the hub has a search key (SEARCH_API_KEY). */
  needsSearch?: boolean;
  /** slack_read / slack_post: offered only while the bot's own Slack connection is on. */
  needsSlack?: boolean;
  /**
   * In a tainted run the card says so first (reason external_content), with this note. alwaysAsk tools always
   * ask; any other tool with a note asks only in a tainted run, whatever the rule (schedule_followup).
   */
  taintNote?: string;
}

/** A tool with its argument type erased, as stored in the registry. */
export interface RegisteredTool extends BrowserHooks<Record<string, unknown>> {
  name: string;
  description: string;
  schema: ArgsSchema;
  toolClass: ToolClass;
  categories: ActionCategory[];
  returnsExternalContent: boolean;
  writesMemory: boolean;
  statusLine(args: Record<string, unknown>): string;
  summarize(args: Record<string, unknown>): string;
  describeForApproval(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string | ToolOutput>;
  /** JSON schema offered to the model when it is not derived from `schema` (connector tools). */
  jsonSchema?: Record<string, unknown>;
  /** Set for tools from a connector (MCP server). */
  connector?: {
    id: string;
    name: string;
    /** Reviewed, and the server says the tool stays inside the app (openWorldHint false): the card says "Ändrar i <name>". */
    internal?: boolean;
    /** Content from inbox connectors cannot confer authority to act. */
    mailSource?: boolean;
    /** Reviewed read with explicit idempotent and non-destructive annotations. */
    parallelRead?: boolean;
    /** Reviewed create_draft with no external action category. */
    localDraft?: boolean;
    /** Only set for a pinned, reviewed operation on its canonical endpoint. */
    editorial?: import("./editorial.js").EditorialOperation;
    /** Discovery hint only. Carries no authority. */
    sourceReader?: SourceReader;
    /** A reviewed, canonical Relay operation. Never inferred from the model name. */
    relay?: "get_post" | "list_posts" | "unpublish_post" | "edit_published_post" | "replace_post_image";
    /** Exact current tool definition for the owner's restricted background workflow. */
    reviewedHash?: string | null;
  };
  /** False for connector tools no admin has reviewed yet. */
  reviewed?: boolean;
  /** M7 step B: a connector tool whose description or schema changed since an admin reviewed it (reviewed is then false). */
  changedSinceReview?: boolean;
  /** Overrides the default rule derived from class and categories. */
  defaultRule?: ToolRule;
  /** See ToolDefinition.allowedRules. */
  allowedRules?: ToolRule[];
  /** See ToolDefinition.addressArg. */
  addressArg?: string;
  /** See ToolDefinition.yieldsLinks (always true for connector tools). */
  yieldsLinks?: boolean;
  notInScan?: boolean;
  notForOtherOwners?: boolean;
  /** See ToolDefinition.ownerPrivate. */
  ownerPrivate?: boolean;
  /** See ToolDefinition.needsImageModel. */
  needsImageModel?: boolean;
  /** See ToolDefinition.needsSearch. */
  needsSearch?: boolean;
  /** See ToolDefinition.needsSlack. */
  needsSlack?: boolean;
  taintNote?: string;
  /** The server's display title (connector tools). */
  title?: string | null;
  /**
   * ask_bot: the gateway does not call `execute` but starts an exchange with another bot and
   * parks the run until it ends (see collab/exchanges.ts).
   */
  startsExchange?: boolean;
  /** hand_off: the gateway hands the task to another bot; the run does not park. */
  startsHandoff?: boolean;
  /**
   * task_submit / task_verify: offered only while the bot has a task in that role (assignee: taken; verifier:
   * waiting for its check). Keeps the prompt small; the tool itself still checks the task on every call.
   */
  needsTaskRole?: "assignee" | "verifier";
  /** handoff_accept / handoff_decline: offered and allowed only in a run handling a hand-over. */
  onlyInHandoff?: boolean;
  /** handoff_decline: once it succeeds the run ends without another model turn. */
  endsRun?: boolean;
  /** create_suggestion: offered and allowed only in a scan (P-02, P-04). */
  onlyInScan?: boolean;
  /** propose_improvement: offered and allowed only in a weekly reflection (L-04, L-05). */
  onlyInReflection?: boolean;
  /** Available only when the owner asks about model settings in a private conversation. */
  onlyInModelSettings?: boolean;
  /** team_overview: offered and allowed only to the person's main bot (B-17). */
  onlyPrimary?: boolean;
  /** See ToolDefinition.alwaysAsk. */
  alwaysAsk?: boolean;
  /** M7 step B, search_tools: offered and allowed only while the run loads connector tools on demand. */
  onlyInToolSearch?: boolean;
  /** R5, delegate_research: offered and allowed only where the engine runs parts (SpecOpts.research), never in a part. */
  runsResearch?: boolean;
  /** ask_owner: the gateway parks the run on a choice card; execute is never called. */
  asksOwner?: boolean;
  precheck?(args: Record<string, unknown>, ctx: ToolContext): Promise<string | null>;
}

/** Arguments reaching these functions always come from `schema.parse`, so the casts are safe. */
export function defineTool<S extends ArgsSchema>(def: ToolDefinition<S>): RegisteredTool {
  return {
    name: def.name,
    description: def.description,
    schema: def.schema,
    toolClass: def.toolClass,
    categories: def.categories,
    returnsExternalContent: def.returnsExternalContent ?? false,
    writesMemory: def.writesMemory ?? false,
    statusLine: (args) => def.statusLine(args as z.infer<S>),
    summarize: (args) => def.summarize(args as z.infer<S>),
    describeForApproval: (args, ctx) =>
      def.describeForApproval ? def.describeForApproval(args as z.infer<S>, ctx) : Promise.resolve(def.summarize(args as z.infer<S>)),
    execute: (args, ctx) => def.execute(args as z.infer<S>, ctx),
    ...(def.alwaysAsk ? { alwaysAsk: true } : {}),
    ...(def.browser ? { browser: true } : {}),
    ...(def.defaultRule ? { defaultRule: def.defaultRule } : {}),
    ...(def.allowedRules ? { allowedRules: def.allowedRules } : {}),
    ...(def.addressArg ? { addressArg: def.addressArg } : {}),
    ...(def.yieldsLinks ? { yieldsLinks: true } : {}),
    ...(def.notInScan ? { notInScan: true } : {}),
    ...(def.notForOtherOwners ? { notForOtherOwners: true } : {}),
    ...(def.ownerPrivate ? { ownerPrivate: true } : {}),
    ...(def.onlyInModelSettings ? { onlyInModelSettings: true } : {}),
    ...(def.needsImageModel ? { needsImageModel: true } : {}),
    ...(def.needsSearch ? { needsSearch: true } : {}),
    ...(def.needsSlack ? { needsSlack: true } : {}),
    ...(def.taintNote ? { taintNote: def.taintNote } : {}),
    ...(def.approvalPolicy
      ? { approvalPolicy: (args: Record<string, unknown>, ctx: ToolContext) => def.approvalPolicy!(args as z.infer<S>, ctx) }
      : {}),
    ...(def.prepareApproval
      ? { prepareApproval: (args: Record<string, unknown>, ctx: ToolContext) => def.prepareApproval!(args as z.infer<S>, ctx) }
      : {}),
    ...(def.startsLogin ? { startsLogin: (args: Record<string, unknown>, ctx: ToolContext) => def.startsLogin!(args as z.infer<S>, ctx) } : {}),
    ...(def.precheck ? { precheck: (args: Record<string, unknown>, ctx: ToolContext) => def.precheck!(args as z.infer<S>, ctx) } : {}),
  };
}

/** The tool ran but failed; the Swedish message goes back to the model. */
export class ToolError extends Error {
  /** True when the message carries content from outside (e.g. a connector's error text): taints the run. */
  readonly external: boolean;
  /** Machine-readable reason (recorded on the tool call); "tool_failed" when not given. */
  readonly code: ToolCallErrorCode;
  /** run_code: the structured result of code that ran and failed, stored on the tool call. */
  readonly codeResult?: ToolCallCode;
  constructor(message: string, opts: { external?: boolean; code?: ToolCallErrorCode; codeResult?: ToolCallCode } = {}) {
    super(message);
    this.name = "ToolError";
    this.external = opts.external ?? false;
    this.code = opts.code ?? "tool_failed";
    if (opts.codeResult) this.codeResult = opts.codeResult;
  }
}

/** The gateway or the tool refused to act (recorded with outcome "refused"). */
export class ToolRefusal extends Error {
  readonly code: ToolCallErrorCode;
  constructor(message: string, code: ToolCallErrorCode = "refused") {
    super(message);
    this.name = "ToolRefusal";
    this.code = code;
  }
}
