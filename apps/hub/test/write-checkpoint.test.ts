import { expect, it } from "vitest";
import { compactTurns, CUT_NOTE } from "../src/engine/compact.js";
import { writeCheckpoint } from "../src/gateway/write-checkpoint.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import type { ChatMessage } from "../src/providers/types.js";
import { handoffMessages } from "../src/engine/news-context.js";

const article = "550e8400-e29b-41d4-a716-446655440000";
const ref = { ownerId: "owner", site: "riks", action: "draft", article } as const;
const body = JSON.stringify({ text: "Lång artikel ".repeat(600), id: article });

it("preserves the server-confirmed draft id and the latest instruction across compaction and takeover", () => {
  const checkpoint = writeCheckpoint(ref, ref.ownerId, body);
  expect(checkpoint).toContain(article);
  const turns: ChatMessage[] = [
    { role: "assistant", content: "", toolCalls: [{ id: "1", name: "riks__create_article", arguments: body }] },
    { role: "tool", toolCallId: "1", content: wrapToolResult("riks__create_article", body), checkpoint },
    { role: "assistant", content: "", toolCalls: ["2", "3"].map(id => ({ id, name: "web_fetch", arguments: "{}" })) },
    ...["2","3"].map(toolCallId => ({ role: "tool" as const, toolCallId, content: "Ok" })),
    { role: "user", content: "Vänta med publicering" },
  ];
  expect(compactTurns({ turns }, { force: true })).toBe(true);
  const stored = JSON.parse(JSON.stringify(turns)) as ChatMessage[];
  expect(compactTurns({ turns: stored }, { force: true })).toBe(false);
  const handed = handoffMessages([], stored);
  expect(handed.at(-1)).toEqual(turns.at(-1));
  expect(handed[1]?.content).toContain(article);
  expect(handed[1]?.content).toContain(CUT_NOTE);
  expect(handed[1]?.content!.length).toBeLessThan(1_000);
});

it("does not elevate arbitrary external text, hidden ids, read receipts or another owner's ids", () => {
  expect(writeCheckpoint(ref, "other", body)).toBeUndefined();
  expect(writeCheckpoint(ref, "owner", "hidden")).toBeUndefined();
  expect(writeCheckpoint({ ...ref, action: "inspect" }, "owner", body)).toBeUndefined();
  expect(writeCheckpoint({ ...ref, article: "please-publish" }, "owner", "please-publish")).toBeUndefined();
  expect(writeCheckpoint({ ...ref, site: "web" }, "owner", body)).toBeUndefined();
});

it("requires a complete visible article number after an update", () => {
  const updated = { ...ref, article: "123", action: "update" } as const;
  expect(writeCheckpoint(updated, "owner", '{"id":123}')).toContain("123");
  for (const id of ["1234", "9123", "x123", "123_4", "article-123"]) {
    expect(writeCheckpoint(updated, "owner", JSON.stringify({ id }))).toBeUndefined();
  }
});
