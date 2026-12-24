import { TOOL_RESULT_CLOSE } from "../gateway/wrap.js";
import { type ChatMessage, estimateMessagesTokens } from "../providers/types.js";

/**
 * Long runs: a run that works through hundreds of pages cannot carry every page it has read. When the run's
 * turns have grown by COMPACT_EVERY tokens since the last time, the tool results older than the latest
 * KEEP_RECENT are cut to their start, and so are the long arguments of the older tool calls (a table row,
 * a file or code the bot wrote). In steps, not at every call, so the provider's prompt cache holds between
 * the cuts. What the bot found it has already acted on (saved, registered, written down) or can fetch again;
 * the calls themselves stay, with short arguments whole.
 */

/** Estimated tokens the turns may grow by between two cuts. */
export const COMPACT_EVERY = 40_000;
/** The latest tool results (and tool calls) that are never cut. */
export const KEEP_RECENT = 6;
/** A forced cut (the provider said the request is too long) keeps only these. */
export const KEEP_RECENT_FORCED = 2;
/** Characters kept of a cut result (its wrapper's opening and the start of the data). */
export const KEEP_CHARS = 600;
/** Arguments longer than this are cut in older calls; the start is kept (addresses are usually there). */
export const ARGS_KEEP_CHARS = 1000;
const ARGS_START_CHARS = 300;

export const CUT_NOTE = "[Hubbens anteckning] Resultatet är förkortat. Läs tillbaka vid behov. Upprepa aldrig en ändring för att få ett nytt kvitto.";
/** Stands in for a cut call's arguments (valid JSON). */
export const ARGS_CUT_NOTE = "Argumenten är förkortade. Kontrollera utfallet i verktygssvaret innan du fortsätter.";

export interface Compactable {
  turns: ChatMessage[];
  /** The turns' estimated tokens right after the latest cut (0 before the first). */
  compactedAt?: number;
}

/**
 * Cuts old tool results and arguments when it is time, or at once with force (keeping fewer).
 * Returns true when something was cut (the state should be saved).
 */
export function compactTurns(state: Compactable, opts: { force?: boolean; news?: boolean; watch?: boolean } = {}): boolean {
  const interval = opts.news ? 6000 : COMPACT_EVERY;
  const growth = estimateMessagesTokens(state.turns) - (state.compactedAt ?? 0);
  const early = !opts.force && growth < interval;
  if (early && !(opts.news && opts.watch)) return false;
  // The model must see every page in its latest parallel batch before we shorten older results.
  const lastBatch = opts.news ? state.turns.findLast(t => t.role === "assistant") : null;
  const keep = opts.force ? KEEP_RECENT_FORCED : opts.news
    ? Math.max(3, lastBatch?.role === "assistant" ? lastBatch.toolCalls?.length ?? 0 : 0)
    : KEEP_RECENT;
  const toolTurns = state.turns.flatMap((t, i) => (t.role === "tool" ? [i] : []));
  // A watch can finish a large parallel search, then make many small calls.
  // Do not carry all those result lists for a further 6k tokens. Between normal
  // cuts trim only older indices, never actual articles, source pages or the
  // three newest results. Keep the existing accounting anchor for normal cuts.
  const indices = new Set<string>();
  if (early) {
    if (toolTurns.length <= keep) return false;
    for (const turn of state.turns) if (turn.role === "assistant") {
      for (const call of turn.toolCalls ?? []) {
        if (["web_search", "leif__search", "riks__search_articles", "table_read"].includes(call.name)) indices.add(call.id);
      }
    }
  }
  let cut = false;
  for (const i of toolTurns.slice(0, -keep)) {
    const t = state.turns[i]!;
    if (t.role !== "tool") continue;
    if (early && (!indices.has(t.toolCallId) || t.content.length < 4000)) continue;
    const long = t.content.length > KEEP_CHARS + TOOL_RESULT_CLOSE.length + CUT_NOTE.length + 2 &&
      !(t.checkpoint && t.content.endsWith(CUT_NOTE));
    if (!long && !t.imageIds?.length) continue;
    const wrapped = t.content.trimEnd().endsWith(TOOL_RESULT_CLOSE);
    const note = t.checkpoint ? "[Hubbens anteckning] " + t.checkpoint + "\n" : "";
    const content = long ? `${t.content.slice(0, KEEP_CHARS)}\n${wrapped || t.checkpoint ? `${TOOL_RESULT_CLOSE}\n` : ""}${note}${CUT_NOTE}` : t.content;
    // Screenshots of old pages go too.
    state.turns[i] = { role: "tool", toolCallId: t.toolCallId, content, ...(t.checkpoint ? { checkpoint: t.checkpoint } : {}) };
    cut = true;
  }
  if (early) {
    if (cut) state.compactedAt = Math.max(0, estimateMessagesTokens(state.turns) - growth);
    return cut;
  }
  // The calls' own arguments: all but the latest `keep` calls, when long.
  const calls = state.turns.flatMap((t, i) => (t.role === "assistant" && t.toolCalls ? t.toolCalls.map((_, k) => [i, k] as const) : []));
  for (const [i, k] of calls.slice(0, -keep)) {
    const t = state.turns[i]!;
    if (t.role !== "assistant" || !t.toolCalls) continue;
    const call = t.toolCalls[k]!;
    if (call.arguments.length <= ARGS_KEEP_CHARS) continue;
    const toolCalls = [...t.toolCalls];
    toolCalls[k] = { ...call, arguments: JSON.stringify({ _hubben: ARGS_CUT_NOTE, start: call.arguments.slice(0, ARGS_START_CHARS) }) };
    state.turns[i] = { ...t, toolCalls };
    cut = true;
  }
  state.compactedAt = estimateMessagesTokens(state.turns);
  return cut;
}
