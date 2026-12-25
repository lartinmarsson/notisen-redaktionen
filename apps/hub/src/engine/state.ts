import type { ChatMessage, ModelToolCall } from "../providers/types.js";
import type { SkillSnapshot } from "../skills/service.js";

/** A tool batch from one model turn that is parked on an approval or on another bot's answer. */
export interface PendingToolBatch {
  calls: ModelToolCall[];
  /** Index of the call waiting; earlier calls already have results in `turns`. */
  index: number;
  /** Parked on an approval card (null when parked on an exchange). */
  approvalId: string | null;
  /** Parked on another bot's answer (ask_bot). */
  exchangeId?: string | null;
  /** Parked on "Logga in åt mig" (browser_request_login) until the owner presses Klar, cancels, or it expires. */
  loginId?: string | null;
  toolCallRowId: string;
}

/**
 * Set on a run that answers another bot's question (trigger "exchange") or works on a task
 * another bot handed over (trigger "handoff").
 */
export interface ExchangeRunContext {
  exchangeId: string;
  /** Missing on runs stored before hand-overs existed: "ask". */
  kind?: "ask" | "handoff";
  askerBotId: string;
  askerBotName: string;
  askerOwnerId: string;
  askerOwnerName: string;
  /** The asker has another owner than this bot: approval categories are always asked (S-12). */
  crossOwner: boolean;
  /** Bot ids that asked so far, oldest first, the asker last (S-09). */
  chain: string[];
}

/**
 * M6 step B: a run answering in Slack (trigger "slack"). Who asked decides the rules (X-05): the owner as in
 * the app (apart from privacy); a colleague or a colleague's bot exactly as a colleague's bot (crossOwner).
 */
export interface SlackRunContext {
  slackThreadId: string;
  channelName: string | null;
  isDm: boolean;
  /** A direct message between the owner and the bot: the only place the owner's personal notes are used. */
  ownerDm: boolean;
  /** external_bot: a Slack bot outside Redaktionen that the owner has allowed (crossOwner rules). */
  asker: "owner" | "person" | "bot" | "own_bot" | "external_bot";
  askerName: string;
  /** For a bot: its owner's name. */
  askerOwnerName: string | null;
  /** Asked by another person in Redaktionen or their bot: every write asks the owner, no memory, no personal notes. */
  crossOwner: boolean;
  /** External Slack bots the owner has allowed this bot to talk with (names; @Namn mentions them). */
  externalBots?: string[];
}

/**
 * Everything the loop needs to continue, persisted in runs.state after every step so a run
 * parked on an approval resumes after a hub restart.
 */
export interface RunState {
  version: 1;
  /** Original pair for a planned Claude start, including after a parked run resumes. */
  quotaPair?: { primary: string; reserve: string };
  /** Earlier thread messages (trimmed to the token budget) captured at run start. */
  history: ChatMessage[];
  /** The conversation inside this run: user messages, assistant turns, tool results. */
  turns: ChatMessage[];
  /** Ids of user messages already given to the model (trigger + steering). */
  injectedMessageIds: string[];
  /** Latest message written by a person in this run; the only allowed memory source. */
  humanSourceMessageId: string | null;
  /** Tools approved under ask_once_per_run in this run. */
  approvedOnceTools: string[];
  /**
   * True once a tool returning outside content (web page, file, …) has returned in this run.
   * From then on model-generated memory writes need approval. The gateway may instead
   * reconstruct an explicit owner directive without using a single model argument.
   */
  tainted: boolean;
  /** Active mail exposure, including the history actually passed to this run. Survives parking. */
  untrustedMail?: boolean;
  /** Only a new source (direct read, trigger, delegated result or incoming exchange) is retained on runs. */
  mailSource?: boolean;
  pending: PendingToolBatch | null;
  /** Only on runs answering another bot (trigger "exchange") or handling a hand-over ("handoff"). */
  exchange?: ExchangeRunContext | null;
  /**
   * The run was started by something no person wrote in this thread (a hand-over, a board
   * post): remember/forget are not offered and are refused (M-04).
   */
  memoryBlocked?: boolean;
  /** A run for a task ("ärende", trigger board_post): the responsible bot's work, or the verifier's check. */
  boardTask?: "work" | "verify";
  /**
   * The owner wrote while the bot was working and the bot has not acted since: its next answer without a
   * tool call is the answer to that message, not the end of the task (the loop then asks it to go on).
   */
  steerPending?: boolean;
  /** Long jobs (goal.ts): checks that sent the bot back to work, and the tool calls the run had at the latest check. */
  goalChecks?: number;
  goalCheckedAt?: number;
  /** The model gave an empty final answer and was asked once to write it. */
  emptyNudged?: boolean;
  /** The answer stopped at the length limit and the model was asked once to go on. */
  lengthContinued?: boolean;
  /** Long runs: the turns' estimated tokens right after old tool results were last cut (compact.ts). */
  compactedAt?: number;
  /** The run waited for the owner (a card their new message closed): that message is not an interjection in ongoing work. */
  cardClosedByMessage?: boolean;
  /** A request for options alone cannot trigger any other tool before a reply. */
  buttonRequest?: boolean;
  /** The self-check (L-01) has run for this run; it runs at most once, and so does its correction. */
  checked?: boolean;
  /**
   * L-02: the independent review has run ("done"), or found remarks and the one correction pass is
   * under way ("correcting"; the next final answer is the corrected one). It runs at most once.
   */
  reviewed?: "done" | "correcting";
  /** L-04: the run is a weekly reflection (locked like a scan; only propose_improvement may write). */
  reflection?: boolean;
  /**
   * Leak guard: addresses the run has read (web pages, connector results, the task the hub gave it).
   * In a tainted run web_fetch / browser_open ask unless the address is here or in a person's message.
   */
  seenUrls?: string[];
  /**
   * R-10: the skill the run uses (from the start, or once use_skill loaded it). Its askTools ask in
   * the gateway; its requirements join the self-check, which is on for the run.
   */
  skill?: SkillSnapshot | null;
  /** M6 step B: set on runs answering in Slack. */
  slack?: SlackRunContext | null;
  /** M7 step B: the latest model call loaded connector tools on demand (search_tools). */
  toolSearch?: boolean;
  /** M7 step B: connector tools (model names) search_tools found in this run; offered as ordinary tools from then on. */
  foundTools?: string[];
}

export function emptyRunState(): RunState {
  return {
    version: 1,
    history: [],
    turns: [],
    injectedMessageIds: [],
    humanSourceMessageId: null,
    approvedOnceTools: [],
    tainted: false,
    pending: null,
  };
}
