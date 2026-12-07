import { formatStockholm, STOCKHOLM } from "../lib/time.js";
import type { ChatMessage } from "../providers/types.js";
import type { RunState } from "./state.js";

/**
 * Speed: the clock is no longer in the system prompt (it changed every minute and broke the provider's prompt
 * cache). Each person's message carries when it was sent instead, and a run the hub starts carries its start.
 * The same text in the run that got the message and in later runs' history, so the start of a call stays the same.
 */
export function stampPersonText(sentAt: Date, text: string): string {
  return `[Skickat ${formatStockholm(sentAt)}]\n${text}`;
}

const STAMP_LINE = /^\[(?:Skickat|Uppdraget startade) [^\]\n]*\]\n/;

/** The user turns without their stamps (the demo model reads the person's words as commands). */
export function unstampMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => (m.role === "user" && STAMP_LINE.test(m.content) ? { role: "user", content: m.content.replace(STAMP_LINE, "") } : m));
}

/** The start of a run the hub started (a routine, a webhook, a question from a bot …). */
export function runStartStamp(startedAt: Date): string {
  return `[Uppdraget startade ${formatStockholm(startedAt)}]`;
}

/** "lördag 5 december 2026" in Europe/Stockholm: the system prompt's date, which changes only at midnight. */
export function stockholmDay(date: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: STOCKHOLM, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date);
}

/**
 * Puts the run's start on its first user turn (a hub-started run has no person's message to carry the time).
 * With no user turn of its own (a group turn answering the last message), on the history's last user turn.
 */
export function stampRunStart(state: RunState, startedAt: Date): void {
  const stamp = runStartStamp(startedAt);
  const at = (list: ChatMessage[], i: number) => {
    const m = list[i];
    if (m?.role !== "user") return false;
    list[i] = { role: "user", content: `${stamp}\n${m.content}` };
    return true;
  };
  const first = state.turns.findIndex((t) => t.role === "user");
  if (first >= 0 && at(state.turns, first)) return;
  const last = state.history.map((m) => m.role).lastIndexOf("user");
  if (last >= 0) at(state.history, last);
}
