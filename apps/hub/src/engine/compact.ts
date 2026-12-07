import { TOOL_RESULT_CLOSE } from "../gateway/wrap.js";
import { type ChatMessage, estimateMessagesTokens } from "../providers/types.js";

/**
 * Long runs: a run that works through hundreds of pages cannot carry every page it has read. When the run's
 * turns have grown by COMPACT_EVERY tokens since the last time, the tool results older than the latest
 * KEEP_RECENT are cut to their start. In steps, not at every call, so the provider's prompt cache holds
 * between the cuts. What the bot found it has already acted on (saved, registered, written down) or can
 * fetch again; the calls themselves, with their arguments, stay.
 */

/** Estimated tokens the turns may grow by between two cuts. */
export const COMPACT_EVERY = 40_000;
/** The latest tool results that are never cut. */
export const KEEP_RECENT = 6;
/** Characters kept of a cut result (its wrapper's opening and the start of the data). */
export const KEEP_CHARS = 600;

export const CUT_NOTE = "[Hubbens anteckning] Resten av resultatet är bortklippt för att spara plats. Behöver du det igen: anropa verktyget på nytt.";

export interface Compactable {
  turns: ChatMessage[];
  /** The turns' estimated tokens right after the latest cut (0 before the first). */
  compactedAt?: number;
}

/** Cuts old tool results when it is time. Returns true when something was cut (the state should be saved). */
export function compactTurns(state: Compactable): boolean {
  if (estimateMessagesTokens(state.turns) < (state.compactedAt ?? 0) + COMPACT_EVERY) return false;
  const toolTurns = state.turns.flatMap((t, i) => (t.role === "tool" ? [i] : []));
  let cut = false;
  for (const i of toolTurns.slice(0, -KEEP_RECENT)) {
    const t = state.turns[i]!;
    if (t.role !== "tool") continue;
    const long = t.content.length > KEEP_CHARS + TOOL_RESULT_CLOSE.length + CUT_NOTE.length + 2;
    if (!long && !t.imageIds?.length) continue;
    const wrapped = t.content.trimEnd().endsWith(TOOL_RESULT_CLOSE);
    const content = long ? `${t.content.slice(0, KEEP_CHARS)}\n${wrapped ? `${TOOL_RESULT_CLOSE}\n` : ""}${CUT_NOTE}` : t.content;
    // Screenshots of old pages go too.
    state.turns[i] = { role: "tool", toolCallId: t.toolCallId, content };
    cut = true;
  }
  state.compactedAt = estimateMessagesTokens(state.turns);
  return cut;
}
