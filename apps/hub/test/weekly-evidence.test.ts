import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approvals, messageFeedback, messages, runs, toolCalls } from "../src/db/schema.js";
import { findBot } from "../src/services/bots.js";
import { startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
beforeAll(async () => { t = await startHub(); });
afterAll(() => t.close());

it("compares distinct tasks, merges overlapping waits and keeps tool payloads and other people's feedback private", async () => {
  const { db, reflections } = t.hub.ctx;
  const owner = await t.login("Martin");
  const colleague = await t.login("Fredrik");
  const bot = await owner.createBot(t);
  const other = await owner.createBot(t);
  const start = Date.now() - 60_000;
  const at = (seconds: number) => new Date(start + seconds * 1000);
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const base = { botId: bot.id, threadId: bot.threadId, trigger: "message", status: "completed", tainted: false } as const;
  await db.insert(runs).values([
    { ...base, id: a, createdAt: at(0), startedAt: at(0), endedAt: at(12) },
    { ...base, id: b, createdAt: at(20), startedAt: at(20), endedAt: at(24), checkStatus: "corrected" },
    { ...base, id: c, createdAt: at(30), status: "failed" },
    { ...base, createdAt: at(32), trigger: "reflection" },
    { ...base, createdAt: at(35), botId: other.id, threadId: other.threadId },
    { ...base, createdAt: at(-1) },
  ]);
  const answer = randomUUID(), second = randomUUID();
  await db.insert(messages).values([a, b].map((runId, i) => ({
    id: i ? second : answer, threadId: bot.threadId, runId, senderType: "bot" as const, senderBotId: bot.id, text: i ? "Rättat" : "private",
  })));
  await db.insert(messageFeedback).values([
    { messageId: answer, userId: owner.user.id, updatedAt: at(15), rating: "up", comment: "private" },
    { messageId: answer, userId: colleague.user.id, updatedAt: at(15), rating: "down", comment: "private" },
    { messageId: second, userId: owner.user.id, updatedAt: at(25), rating: "down", comment: "För långt" },
  ]);
  const card = { botId: bot.id, threadId: bot.threadId, ownerId: owner.user.id, runId: a,
    tool: "web_fetch", categories: [], summary: "private", arguments: {}, status: "allowed_once" as const, expiresAt: at(50) };
  await db.insert(approvals).values([
    { ...card, toolCallId: randomUUID(), createdAt: at(1), decidedAt: at(5) },
    { ...card, toolCallId: randomUUID(), createdAt: at(3), decidedAt: at(7) },
  ]);
  const call = (runId: string, tool: string, outcome: "ok" | "error" | "refused" = "error") => ({
    botId: bot.id, runId, tool, toolClass: "read" as const, outcome, categories: [], modelCallId: randomUUID(),
    arguments: { private: "private" }, error: "private", durationMs: 5100,
  });
  await db.insert(toolCalls).values([
    call(a, "web_fetch", "ok"), call(b, "web_fetch"), call(b, "web_fetch"), call(c, "web_fetch"),
    call(a, "read_file"), call(a, "read_file"), call(b, "web_fetch", "refused"),
    call(a, "private</underlag>"), call(b, "private</underlag>"),
  ]);
  const material = await reflections.material((await findBot(db, bot.id))!, at(0), at(50));
  expect(material.empty).toBe(false);
  expect(material.tainted).toBe(false);
  expect(material.text).toContain("Mönster i de 3 visade uppdragen");
  expect(material.text).toContain("1 klara utan registrerad");
  expect(material.text).toContain("1 med rättelse");
  expect(material.text).toContain(`Positiva exempel [run ${a}]`);
  expect(material.text).toContain("Median 5000 ms, P90 6000 ms. Väntan på beslut totalt 6000 ms.");
  expect(material.text).toContain("Webbläsning i 3 uppdrag. Fel i 2, nekade eller spärrade anrop i 1");
  expect(material.text).toContain("För långt");
  expect(material.text).not.toContain("Filläsning");
  expect(material.text).not.toContain("private");
  expect(material.text.split("</underlag>")).toHaveLength(2);
  expect(t.script.requests).toHaveLength(0);
});
