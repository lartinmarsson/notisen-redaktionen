import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LOOP_ANSWER_NOTE, REPEATED_TOOL_NOTE } from "../src/engine/tool-loop.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

describe("repeated tool failures in the engine", () => {
  const unknown = { toolCalls: [{ name: "finns_inte", args: {} }] };
  const invalid = { toolCalls: [{ name: "write_file", args: {} }] };

  it("appends a matching tool reply for each skip and asks for a summary on the next repeat", async () => {
    const bot = await martin.createBot(t);
    t.script.push(unknown, invalid, unknown, invalid, unknown, invalid, { text: "Filen kunde inte skrivas." });
    const run = await martin.waitForRun((await martin.send(bot.id, "Skriv filen")).runId!);
    expect(run.status).toBe("completed");
    const { toolCalls } = (await martin.get(`/runs/${run.id}`)).body;
    expect(toolCalls.map((c: { errorCode: string }) => c.errorCode)).toEqual([
      "unknown_tool", "invalid_arguments", "unknown_tool", "invalid_arguments",
    ]);
    const summary = t.script.requests[6]!;
    expect(summary.at(-1)).toEqual({ role: "user", content: LOOP_ANSWER_NOTE });
    expect(t.script.offered[6]).toEqual([]);
    const replies = summary.filter(m => m.role === "tool" && m.content?.includes(REPEATED_TOOL_NOTE));
    expect(replies).toHaveLength(2);
    const ids = summary.flatMap(m => m.role === "assistant" ? m.toolCalls?.map(c => c.id) ?? [] : []);
    expect(replies.map(m => m.role === "tool" && m.toolCallId)).toEqual(ids.slice(-2));
  });

  it("executes a corrected call after a skip, then lets the next identical request through", async () => {
    const bot = await martin.createBot(t);
    const fixed = { toolCalls: [{ name: "write_file", args: { path: "klar.txt", content: "Test" } }] };
    t.script.push(invalid, invalid, invalid, fixed, fixed, { text: "Klart." });
    const run = await martin.waitForRun((await martin.send(bot.id, "Skriv Test i klar.txt")).runId!);
    expect(run.status).toBe("completed");
    const { toolCalls } = (await martin.get(`/runs/${run.id}`)).body;
    expect(toolCalls.map((c: { outcome: string }) => c.outcome)).toEqual(["error", "error", "ok", "ok"]);
  });
});
