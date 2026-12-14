import { lt } from "drizzle-orm";
import type { Config } from "../config.js";
import type { DbOrTx } from "../db/client.js";
import { runTranscripts } from "../db/schema.js";
import { type ChatMessage, estimateMessagesTokens } from "../providers/types.js";
import type { RunRow } from "../services/serialize.js";
import type { RunState } from "./state.js";

/** Put after a call whose result never came (the run ended first), so every call has its result. */
export const UNFINISHED_RESULT = "[Hubbens anteckning] Verktyget blev inte klart: uppdraget avslutades innan resultatet kom.";

type ToolMessage = Extract<ChatMessage, { role: "tool" }>;

/**
 * The run's turns made safe to send again: a provider answers 400 to a tool call without its result, so a
 * call left without one (a run stopped mid-batch, parked on a card) gets a short hub-written result after the
 * results that did come. Results without their call and empty assistant turns are dropped, images never kept
 * (their ids are). Everything else stays word for word and in order: that is what the prompt cache matches.
 */
export function completeTurns(turns: readonly ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]!;
    if (t.role === "tool" || t.role === "system") continue;
    if (t.role !== "assistant" || !t.toolCalls?.length) {
      if (t.role === "assistant" && t.content === null) continue;
      if (t.role === "user" && t.images) {
        const { images: _images, ...kept } = t;
        out.push(kept);
        continue;
      }
      out.push(t);
      continue;
    }
    out.push(t);
    const ids = new Set(t.toolCalls.map((c) => c.id));
    const answered = new Set<string>();
    let j = i + 1;
    for (; j < turns.length && turns[j]!.role === "tool"; j++) {
      const r = turns[j] as ToolMessage;
      if (!ids.has(r.toolCallId) || answered.has(r.toolCallId)) continue;
      answered.add(r.toolCallId);
      const { images: _images, ...kept } = r;
      out.push(kept);
    }
    for (const c of t.toolCalls) if (!answered.has(c.id)) out.push({ role: "tool", toolCallId: c.id, content: UNFINISHED_RESULT });
    i = j - 1;
  }
  return out;
}

/**
 * Speed: keeps what a finished run in a person's DM said and fetched (its turns, word for word) so the thread's
 * next runs replay it for a while (buildHistory). Only runs a person's message started, completed or stopped;
 * never one that does not fit CONTEXT_RESULT_TOKENS (it would never be replayed), never with replay off.
 */
export async function saveTranscript(
  db: DbOrTx,
  config: Pick<Config, "contextResultMs" | "contextResultTokens">,
  run: Pick<RunRow, "id" | "threadId" | "botId" | "trigger" | "groupId" | "status">,
  state: RunState | null,
): Promise<boolean> {
  if (config.contextResultMs <= 0 || !state) return false;
  if (run.trigger !== "message" || run.groupId || state.exchange || state.slack) return false;
  if (run.status !== "completed" && run.status !== "stopped") return false;
  const turns = completeTurns(state.turns);
  if (!turns.some((t) => t.role === "user")) return false;
  const tokens = estimateMessagesTokens(turns);
  if (tokens > config.contextResultTokens) return false;
  await db
    .insert(runTranscripts)
    .values({
      runId: run.id,
      threadId: run.threadId,
      botId: run.botId,
      turns,
      messageIds: [...new Set(state.injectedMessageIds)],
      tainted: state.tainted === true,
      seenUrls: state.seenUrls ?? [],
      tokens,
    })
    .onConflictDoNothing();
  return true;
}

/** Transcripts older than TRANSCRIPT_RETENTION_HOURS go (they hold fetched mail and pages word for word). */
export async function pruneTranscripts(db: DbOrTx, cutoff: Date): Promise<number> {
  return (await db.delete(runTranscripts).where(lt(runTranscripts.createdAt, cutoff)).returning({ runId: runTranscripts.runId })).length;
}
