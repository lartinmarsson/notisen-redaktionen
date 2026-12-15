import { CorrectionWindow, editorialCorrection, hasStylePreference, preferenceSource } from "./memory-corrections.js";
import { declinesMemory, memoryIntent } from "./memory-intent.js";
import { matchMemoryRule } from "./memory-rules.js";
import type { MemoryRow } from "./serialize.js";

type Turn = {
  ownerId: string;
  botId: string;
  threadId: string;
  runId: string;
  text: string;
  createdAt: Date;
  canSave: boolean;
  sectionId: string | null;
  sectionName?: string;
};

// A transferred bot can keep its identifiers. A signal belongs to one owner,
// one bot and one private conversation, even after reassignment.
export const feedbackKey = (ownerId: string, botId: string, threadId: string) => ownerId + "/" + botId + "/" + threadId;

/** One already authenticated private owner turn. No I/O, model or clock calls. */
export function memoryFeedback(feedback: CorrectionWindow, turn: Turn, notes: MemoryRow[]) {
  const { threadId, runId, createdAt, text, canSave } = turn;
  const key = feedbackKey(turn.ownerId, turn.botId, threadId);
  if (!canSave) feedback.clear(key);
  const correction = canSave && editorialCorrection(text);
  if (correction) {
    if (hasStylePreference(correction, notes) ||
        matchMemoryRule(correction.text, notes.filter(n => n.scope === "bot")).kind !== "new") {
      feedback.clear(key, correction.topic);
      return { kind: "skip" } as const;
    }
    return feedback.repeated(key, correction, runId, createdAt)
      ? { kind: "correction", text: correction.text } as const
      : { kind: "skip" } as const;
  }
  const intent = memoryIntent(text, createdAt, turn.sectionId, notes, turn.sectionName);
  // Withdrawals can refer to a preference not yet saved. Cancel pending
  // signals and suggestions without guessing which existing note to remove.
  if (intent.kind !== "forget" && (declinesMemory(text) ||
      /^(?:ångra|glöm|ta bort minnet|forget)(?:[\s.!?,]|$)/iu.test(text.trim()))) {
    feedback.clear(key);
    return { kind: "review" } as const;
  }
  if (intent.kind === "consider") {
    if (canSave && preferenceSource(text)) {
      const match = matchMemoryRule(text, notes.filter(n => n.scope === "bot"));
      if (match.kind === "new" || (match.kind === "replace" && match.note.createdBy === "auto")) return intent;
    }
    return { kind: "skip" } as const;
  }
  if (intent.kind === "forget" || intent.kind === "review") feedback.clear(key);
  return intent;
}
