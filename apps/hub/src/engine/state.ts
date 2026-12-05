import type { ChatMessage, ModelToolCall } from "../providers/types.js";

/** A tool batch from one model turn that is parked on an approval. */
export interface PendingToolBatch {
  calls: ModelToolCall[];
  /** Index of the call waiting for approval; earlier calls already have results in `turns`. */
  index: number;
  approvalId: string;
  toolCallRowId: string;
}

/**
 * Everything the loop needs to continue, persisted in runs.state after every step so a run
 * parked on an approval resumes after a hub restart.
 */
export interface RunState {
  version: 1;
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
   * From then on memory writes always need the owner's approval.
   */
  tainted: boolean;
  pending: PendingToolBatch | null;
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
