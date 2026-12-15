import { describe, expect, it } from "vitest";
import { compactTurns, CUT_NOTE } from "../src/engine/compact.js";
import { partHistory } from "../src/engine/research.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import { type ChatMessage, estimateMessagesTokens } from "../src/providers/types.js";

const source = "https://example.test/underlag";
const body = "Uppgift från underlaget. ".repeat(250) + source;

function step(...reads: { id: string; url?: string; text?: string; name?: string }[]): ChatMessage[] {
  const toolCalls = reads.map(({ id, url = source, name = "web_fetch" }) => ({ id, name, arguments: JSON.stringify({ url }) }));
  return [
    { role: "assistant", content: null, toolCalls },
    ...toolCalls.map(({ id, name }, i) => ({
      role: "tool" as const, toolCallId: id, content: wrapToolResult(name, reads[i]!.text ?? body),
    })),
  ];
}

describe("isolated research history", () => {
  it("keeps the original source and tool IDs while folding only exact repeats in the outgoing prompt", () => {
    const turns = [...step({ id: "a" }), ...step({ id: "b" }), ...step({ id: "c" })];
    const { messages, repeatedSteps } = partHistory(turns);
    expect(repeatedSteps).toBe(2);
    expect(messages[1]!.content).toContain(body);
    expect(messages[5]).toMatchObject({ role: "tool", toolCallId: "c" });
    expect(messages[5]!.content).toContain("steg 1");
    expect(messages[5]!.content).toContain("</verktygsresultat>");
    expect(turns[5]!.content).toContain(body);
    expect(estimateMessagesTokens(messages)).toBeLessThan(estimateMessagesTokens(turns) / 2);
  });

  it("preserves changed results, distinct sources and new evidence in a mixed step", () => {
    const first = [...step({ id: "a" }), ...step({ id: "b" })];
    const changed = partHistory([...first, ...step({ id: "c", text: body + " rättelse" })]);
    expect(changed.repeatedSteps).toBe(0);
    expect(changed.messages.at(-1)!.content).toContain("rättelse");
    const mixed = partHistory([...first, ...step({ id: "c" }, { id: "d", url: source + "/2" })]);
    expect(mixed.repeatedSteps).toBe(0);
    expect(mixed.messages.at(-2)!.content).toContain("steg 1");
    expect(mixed.messages.at(-1)!.content).toContain(body);
    expect(partHistory(step({ id: "e" }, { id: "f" })).repeatedSteps).toBe(0);
  });

  it("never infers repetition from writes, unknown tools or truncated evidence", () => {
    for (const name of ["write_file", "custom_lookup"]) {
      const turns = [...step({ id: "a", name }), ...step({ id: "b", name })];
      expect(partHistory(turns)).toEqual({ messages: turns, repeatedSteps: 0 });
    }
    const turns = [...step({ id: "a" }), ...step({ id: "b" }), ...step({ id: "c" })];
    expect(compactTurns({ turns }, { force: true })).toBe(true);
    const { messages, repeatedSteps } = partHistory(turns);
    expect(messages[1]!.content).toContain(CUT_NOTE);
    expect(messages[3]!.content).toContain(body);
    expect(messages[5]!.content).toContain("steg 2");
    expect(repeatedSteps).toBe(1);
  });
});
