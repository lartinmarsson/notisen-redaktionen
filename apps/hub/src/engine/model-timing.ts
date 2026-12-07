import type { RunTiming } from "../db/schema.js";
import type { ModelTurn } from "../providers/types.js";

/** Speed: the measurement of one finished model call (recordTiming). `usage` as counted for the run (estimated when missing). */
export function timingOf(
  kind: RunTiming["kind"],
  model: string,
  started: number,
  ended: number,
  turn: ModelTurn,
  usage: { inputTokens: number; outputTokens: number },
  firstDeltaMs: number | null = null,
): RunTiming {
  return {
    kind,
    model,
    at: new Date(started).toISOString(),
    ms: ended - started,
    ttftMs: turn.ttftMs ?? firstDeltaMs,
    tokensIn: usage.inputTokens,
    cachedIn: turn.usage?.cachedInputTokens ?? null,
    tokensOut: usage.outputTokens,
    toolCalls: turn.toolCalls.length,
  };
}
