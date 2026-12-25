import { expect, it } from "vitest";
import { isPrivateReply, type OwnerReply, REPLY_WINDOW_MS, replyContext, type ReplySource, shortOwnerReply } from "../src/engine/owner-reply.js";
import { buildSystemPrompt } from "../src/engine/prompt.js";

type Message = ReplySource["message"];
type Run = NonNullable<ReplySource["source"]>;
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 24, 8, 0, seconds));
function row(runId: string, who: "user" | "bot", text: string, seconds: number): Message {
  return {
    id: runId + "-" + who, runId, senderType: who, senderUserId: who === "user" ? "owner" : null,
    senderBotId: who === "bot" ? "bot" : null, text, threadId: "private", kind: "chat", status: "complete",
    slack: null, reportDecision: null, superseded: false, replyToId: null, files: [], addressedBotIds: null,
    createdAt: at(seconds), updatedAt: at(seconds), steered: false,
  };
}
const task = row("r1", "user", "Granska rubriken i samma artikel på våra tre sajter.", 0);
const proposal = row("r1", "bot", "Ska jag byta till den kortare rubriken på första sajten?", 20);
const source: Run = { botId: "bot", threadId: "private", trigger: "message", triggerMessageId: task.id,
  status: "completed", endedAt: at(22), tainted: false, groupId: null, slackThreadId: null, exchangeId: null, skillId: null };
const pair = [proposal, task].map(message => ({ message, source, mailSource: false }));
const reply: OwnerReply = { trigger: row("now", "user", "Ja", 60), ownerId: "owner", runId: "now" };
const context = (rows: ReplySource[], budget = 1_000) => replyContext(rows, reply, "bot", budget);

it.each(["Ja", "KÖR!", "kör på", "Så kör", "Då kör", "Ja, gör det.", "gör samma", "gör samma på alla", "Ja, gör likadant på alla andra sajter"])(
  "recognizes an entire short response: %s", text => expect(shortOwnerReply(text)).toBe(true));
it.each(["Nej", "Ja?", "Ja men gör inte det", "gör samma på alla utom Malmö", "kör nu rutinen", "Han skrev: ja"])(
  "keeps a qualification or a quote on the ordinary path: %s", text => expect(shortOwnerReply(text)).toBe(false));

it("requires the actual owner's own unquoted new DM", () => {
  expect(isPrivateReply(reply, "private")).toBe(true);
  expect(isPrivateReply(reply, "different")).toBe(false);
  const invalid: Partial<Message>[] = [{senderUserId: "other"}, {steered: true}, {runId: "r1"}, {replyToId: task.id},
    {superseded: true}, {files: [{ name: "test.png", path: "/workspace/test.png", size: 2 }]}];
  for (const patch of invalid) expect(isPrivateReply({ ...reply, trigger: { ...reply.trigger, ...patch } }, "private")).toBe(false);
});

it("preserves roles and visible proposal, including prior mail and outside provenance", () => {
  const h = context([{ message: proposal, source: { ...source, tainted: true }, mailSource: true }, pair[1]!]);
  expect(h).toMatchObject({ tainted: true, untrustedMail: true, messages: [
    { role: "user", content: expect.stringContaining(task.text) }, { role: "assistant", content: proposal.text },
  ] });
  expect(context(pair, 5).messages).toEqual([]);
});

it("keeps the owner's correction and skips any intermediate status", () => {
  const correction = { ...row("r1", "user", "Bara första sajten nu", 15), id: "correction", steered: true };
  const progress = { ...row("r1", "bot", "Kontrollerar …", 8), id: "progress" };
  const result = context([pair[0]!, { ...pair[1]!, message: correction }, { ...pair[0]!, message: progress }, pair[1]!]);
  expect(result.messages.map(m => m.content)).toEqual([
    expect.stringContaining(task.text), expect.stringContaining(correction.text), proposal.text,
  ]);
});

it("keeps a linked chain without reviving an earlier unrelated proposal or silently carrying a new task", () => {
  const second = row("r2", "user", "Ja", 28);
  const finished = row("r2", "bot", "Rubriken är ändrad på första sajten.", 35);
  const source2 = { ...source, triggerMessageId: second.id, endedAt: at(38) };
  const rows = [finished, second].map(message => ({ message, source: source2, mailSource: false }));
  const next = { ...reply, trigger: { ...reply.trigger, text: "Gör samma på alla" } };
  const answer = replyContext([...rows, ...pair], next, "bot", 500);
  expect(answer.messages.map(m => m.content)).toEqual([
    expect.stringContaining(task.text), proposal.text, expect.stringContaining(second.text), finished.text,
  ]);
  expect(context(rows).messages).toEqual([]);
  rows[1]!.message = { ...second, text: "Ett nytt uppdrag" };
  expect(context([...rows, ...pair]).messages).toHaveLength(2);
});

it("never reaches past an unfinished, superseded, stale or unrelated message", () => {
  const badAnswers: Partial<Message>[] = [{ senderBotId: "other" }, { threadId: "other" }, { superseded: true },
    { runId: null }, { status: "failed" }, { replyToId: "other" }, { updatedAt: at(75) }, { status: "stopped" }];
  for (const patch of badAnswers)
    expect(context([{ ...pair[0]!, message: { ...proposal, ...patch } }, ...pair]).messages).toEqual([]);
  const badRuns: Partial<Run>[] = [{status: "running"}, {trigger: "webhook"}, {groupId: "group"}, {triggerMessageId: "other"},
    {endedAt: at(65)}, {status: "stopped"}, {exchangeId: "other"}, {botId: "other"}, {skillId: "a"}];
  for (const patch of badRuns)
    expect(context([{ ...pair[0]!, source: { ...source, ...patch } }, ...pair]).messages).toEqual([]);
  const stale = { ...task, createdAt: new Date(+reply.trigger.createdAt - REPLY_WINDOW_MS - 1) };
  for (const message of [stale, { ...task, senderUserId: "other" }, { ...task, runId: "elsewhere" }])
    expect(context([pair[0]!, { ...pair[1]!, message }, ...pair]).messages).toEqual([]);
  expect(context([{ ...pair[1]!, message: row("r3", "user", "Avbryt", 40) }, ...pair]).messages).toEqual([]);
});

it("explains scope and ambiguity without selecting an app or adding authority", () => {
  type Input = Parameters<typeof buildSystemPrompt>[0];
  const guide = buildSystemPrompt({ bot: { name: "Hjälpare", autonomy: "free" } as Input["bot"],
    owner: { name: "Test" } as Input["owner"], notes: [], now: at(70), ownerTopic: "Gör samma på alla" });
  expect(guide).toContain("återstående objekt");
  expect(guide).toContain("inga nya behörigheter");
  expect(guide).toContain("fråga kort");
  expect(guide).not.toContain("unpublish_post");
});
