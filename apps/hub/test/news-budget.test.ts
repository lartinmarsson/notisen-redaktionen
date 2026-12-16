import { expect, it } from "vitest";
import { compactTurns, type Compactable } from "../src/engine/compact.js";
import { estimateMessagesTokens } from "../src/providers/types.js";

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
