import type { MessageFile, ModelQuotaPlan, ModelTier } from "@redaktionen/shared";
import type { BotRow, MessageRow, UserRow } from "../services/serialize.js";
import type { StopKind } from "./signals.js";
import type { DbOrTx } from "../db/client.js";

/** A person's message in the bot's thread; `tier` / `modelId` lock its task (B-08). */
export interface UserMessageInput {
  text: string;
  replyToId?: string | null;
  tier?: ModelTier;
  modelId?: string;
  /** Queue a separate task instead of steering a busy private chat. */
  independent?: boolean;
  /** V-07: files attached to the message (checked by the route: in the sender's workspace). */
  files?: MessageFile[];
  /** R-10: start the run with this skill attached (POST /bots/:id/skills/:id/run); never steers. */
  skillId?: string;
  /** L-02: the person marked the task important: the answer gets an independent review. Steering makes the active run important. */
  important?: boolean;
}

export interface HandleMessageResult {
  message: MessageRow;
  /** The run handling the message (new or steered), or null if no run could start. */
  runId: string | null;
  steered: boolean;
}

/**
 * What the rest of the hub needs from an agent engine. `RunEngine` is the built-in
 * implementation; another engine can replace it behind this interface.
 */
export interface AgentEngine {
  modelCooldowns(): { modelId: string; until: string }[];
  modelQuotaPlan(): ModelQuotaPlan | undefined;
  /** Claim an owner decision atomically with a fresh private task, never steering another task. */
  handleUserMessage(user: UserRow, bot: BotRow, input: UserMessageInput,
    claimDecision?: (tx: DbOrTx, runId: string, queued: boolean) => Promise<void>): Promise<HandleMessageResult>;
  /** Continue a parked run after its approval was decided. */
  resume(runId: string, botId: string): void;
  stop(runId: string, kind?: StopKind): Promise<void>;
  stopBotRuns(botId: string, kind: StopKind): Promise<void>;
  /** M8 step A: cancels the bot's queued work (moved to a new owner); returns how many items. */
  cancelQueuedForBot(botId: string, reason: "transferred"): Promise<number>;
  emergencyStopAll(): Promise<void>;
  /** Group chat steering: closes open approval cards in the thread and resumes their turn. */
  interruptApprovals(threadId: string, botId: string): Promise<void>;
  /** Starts the oldest queued hand-over or board post in the thread if it is free (see run_queue). */
  drain(threadId: string): Promise<void>;
  /** drain() for every thread with something queued. */
  drainAll(): Promise<void>;
  /** Settles routine and trigger history rows left queued or running when their run ended (see RunEngine). */
  reconcileAutomation(graceMs?: number): Promise<void>;
  /** Boot-time recovery of runs left behind by a previous process. */
  recover(): Promise<void>;
  expireApprovals(): Promise<void>;
  startExpiryTimer(intervalMs?: number): void;
  shutdown(): Promise<void>;
  /** Resolves when nothing is running in this process. */
  idle(): Promise<void>;
}
