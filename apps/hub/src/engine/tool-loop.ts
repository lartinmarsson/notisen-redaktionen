import type { ModelToolCall } from "../providers/types.js";

/** Only classifications assigned locally by the gateway. Never infer a
 * failure from model output or text returned by a successful tool. */
type ArgumentFailure = "unknown_tool" | "invalid_json" | "invalid_arguments";
export type LoopFailure = ArgumentFailure | { status: 404 | 410; expires: number };
type Failure = { call: ModelToolCall; reason: ArgumentFailure | 404 | 410; detail: string; at: number; expires: number };

export const REPEATED_TOOL_NOTE =
  "Fel: Samma anrop har redan gett samma fel två gånger. Inget nytt försök gjordes. Rätta argumenten eller använd en annan tillåten källa. Redovisa vad som återstår om det inte går.";
export const LOOP_ANSWER_NOTE =
  "[Hubbens anteckning] Anropen fortsätter att ge samma fel. Skriv ett kort svar utan verktyg. Redovisa vad du faktiskt har fått bekräftat och vad som återstår.";

// Strict identity avoids treating e.g. a different query, cursor, case,
// or an explicit refresh as a retry. Model call IDs vary between turns.
function same(a: ModelToolCall, b: ModelToolCall): boolean {
  return a.name === b.name && a.arguments === b.arguments;
}

/** One live model loop only. Nothing survives a new run, approval, login
 * or exchange. Never suppress part of a batch, or reuse a previous result. */
export class ToolLoop {
  private recent: Failure[] = [];
  private skipped = 0;
  private source: string | null = null;

  private clear() {
    this.recent = [];
    this.skipped = 0;
  }

  /** Give the model a chance to change course after a skipped call. */
  beginTurn(source: string | null): boolean {
    if (source !== this.source) {
      this.source = source;
      this.clear();
    }
    return this.skipped >= 2;
  }

  /** Suppress only the next exact repeat of AA, ABAB or ABCABC. */
  skip(calls: readonly ModelToolCall[]): boolean {
    if (calls.length !== 1) {
      this.clear();
      return false;
    }
    const now = Date.now();
    for (let period = 1; period <= 3 && period * 2 <= this.recent.length; period++) {
      const pair = this.recent.slice(-2 * period);
      // When A was just skipped, requesting A again or moving on to B
      // continues the loop. Never count the synthetic reply as a failure.
      if (!same(pair[0]!.call, calls[0]!) && !(this.skipped === 1 && same(pair[1]!.call, calls[0]!))) continue;
      if (pair.some(f => now >= f.expires || now < f.at)) continue;
      if (pair.slice(0, period).every((f, i) => {
        const other = pair[i + period]!;
        return same(f.call, other.call) && f.reason === other.reason && f.detail === other.detail;
      })) {
        this.skipped++;
        return true;
      }
    }
    this.skipped = 0;
    return false;
  }

  /** A success, permission check, transient error or other useful step
   * breaks the streak. Only the last six failed single-call turns matter. */
  record(call: ModelToolCall, reason: LoopFailure | undefined, detail: string) {
    if (!reason) return this.clear();
    const at = Date.now();
    // A cached 404/410 may already be nearly a minute old when this loop sees it.
    const expires = typeof reason === "string" ? at + 60_000 : reason.expires;
    this.recent.push({ call, reason: typeof reason === "string" ? reason : reason.status, detail, at, expires });
    if (this.recent.length > 6) this.recent.shift();
  }
}
