import { expect, it } from "vitest";
import { compactTurns, type Compactable } from "../src/engine/compact.js";
import { estimateMessagesTokens } from "../src/providers/types.js";
import { wrapToolResult } from "../src/gateway/wrap.js";

// Same 24 pages and 12 model steps in both modes. Counts only the repeated conversation,
// not a provider bill, system prompt, schemas, input caching or the generated output.
function simulate(news: boolean) {
  const state: Compactable = { turns: [] };
  let input = 0;
  let index = 0;
  for (const batch of [1, 1, 3, 5, 1, 1, 1, 2, 1, 1, 1, 6]) {
    const calls = Array.from({ length: batch }, () => ({
      id: String(++index), name: "web_fetch", arguments: JSON.stringify({ url: "https://news.example.test/" + index }),
    }));
    state.turns.push({ role: "assistant", content: null, toolCalls: calls });
    for (const c of calls) state.turns.push({ role: "tool", toolCallId: c.id, content: "a".repeat(9000) });
    compactTurns(state, { news });
    expect(state.turns.slice(-batch).every(t => t.role === "tool" && t.content.length === 9000)).toBe(true);
    input += estimateMessagesTokens(state.turns);
  }
  return input;
}

it("reduces repeated news context while preserving every result from the latest parallel call", () => {
  const previous = simulate(false);
  const news = simulate(true);
  expect(news).toBeLessThan(previous * 0.75);
  console.log(JSON.stringify({ previous, news }));
});

it("releases old search lists after a parallel scan, keeping fresh evidence and every original page", () => {
  const compare = (watch: boolean, size: number) => {
    const state: Compactable = { turns: [] };
    let tokens = 0, index = 0;
    const pages = new Map<string, string>();
    for (const batch of [
      ["leif__search", "riks__search_articles", "table_read", "web_search"],
      ["web_fetch"], ["riks__get_article"], ["web_fetch"], ["hand_off"], ["table_append"],
    ]) {
      const calls = batch.map(name => ({ name, id: String(++index), arguments: "{}" }));
      state.turns.push({ role: "assistant", content: null, toolCalls: calls });
      const latest = new Map<string, string>();
      for (const call of calls) {
        const content = wrapToolResult(call.name, call.name + " " + "x".repeat(batch.length > 1 ? size : 600));
        latest.set(call.id, content);
        if (call.name === "web_fetch" || call.name === "riks__get_article") pages.set(call.id, content);
        state.turns.push({ role: "tool", toolCallId: call.id, content });
      }
      compactTurns(state, { news: true, watch });
      for (const turn of state.turns) if (turn.role === "tool") {
        const original = latest.get(turn.toolCallId) ?? pages.get(turn.toolCallId);
        if (original) expect(turn.content).toBe(original);
      }
      tokens += estimateMessagesTokens(state.turns);
    }
    return tokens;
  };
  let baseline = 0, reduced = 0;
  for (let size = 6000; size < 20000; size += 200) {
    baseline += compare(false, size);
    reduced += compare(true, size);
  }
  console.log(JSON.stringify({ mixedWatchBatches: 70, baseline, reduced }));
  expect(reduced).toBeLessThan(baseline * 0.85);
});
