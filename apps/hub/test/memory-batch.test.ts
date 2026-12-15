import type { Bot } from "@redaktionen/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { memoryJobs, memoryNotes, messages, runs } from "../src/db/schema.js";
import { activeNotesForBot } from "../src/services/memory.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub, owner: Client;
beforeAll(async () => {
  t = await startHub({ config: { autoMemory: true, autoMemoryDelayMs: 0 } });
  owner = await t.login("Martin");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());
const make = () => owner.createBot(t, { smartMemory: true });
const tick = (offset = 0) => t.hub.ctx.autoMemory.tick(new Date(Date.now() + 1_000 + offset));
const notes = async (bot: Bot) => (await activeNotesForBot(t.hub.ctx.db, owner.user.id, bot.id))
  .filter(n => n.createdByBotId === bot.id);
const job = async (bot: Bot) => (await t.hub.ctx.db.select().from(memoryJobs).where(eq(memoryJobs.botId, bot.id)))[0]!;

// Seed private owner turns in the isolated test hub. No chat calls are
// necessary, so every model request seen below is a real extraction.
async function batch(bot: Bot, texts: string[], tied = false) {
  const { db } = t.hub.ctx;
  const botId = bot.id, threadId = bot.threadId;
  const turns = texts.map(text => ({ id: crypto.randomUUID(), runId: crypto.randomUUID(), text }));
  await db.insert(runs).values(turns.map(m => ({
    id: m.runId, botId, threadId, trigger: "message" as const, triggerMessageId: m.id, status: "completed" as const,
  })));
  await db.insert(messages).values(turns.map((m, i) => ({
    ...m, threadId, senderType: "user" as const, senderUserId: owner.user.id,
    createdAt: sql`now() + ${tied ? 0 : i} * interval '1 microsecond'`,
  })));
  const schedule = { runId: turns.at(-1)!.runId, dueAt: new Date() };
  await db.insert(memoryJobs).values({ botId, threadId, ...schedule })
    .onConflictDoUpdate({ target: [memoryJobs.botId, memoryJobs.threadId], set: schedule });
  return turns;
}

it.each([false, true])("drains more than twenty owner directives with no skipped sixth rule or repeated writes (ties=%s)", async tied => {
  const bot = await make();
  const rules = Array.from({ length: 26 }, (_, i) => "Kom ihåg att bevaka kommun " + (i + 1));
  const turns = await batch(bot, rules, tied);
  await tick();
  const saved = await notes(bot);
  expect(saved).toHaveLength(rules.length);
  expect(new Set(saved.map(n => n.sourceMessageId))).toEqual(new Set(turns.map(m => m.id)));
  expect((await job(bot)).dueAt).toBeNull();
  await batch(bot, [rules[0]!, "Tack!"]);
  await tick();
  expect(await notes(bot)).toHaveLength(rules.length);
  expect(t.script.requests).toHaveLength(0);
});

it("defers active owner turns and uses the full section name when the run finishes", async () => {
  const bot = await make();
  const section = (await owner.post("/bot-sections", { name: "Sport" })).body.section;
  expect((await owner.patch("/bots/" + bot.id, { sectionId: section.id })).status).toBe(200);
  const [first, second] = await batch(bot, ["Kom ihåg att bevaka höjdhopp", "Kom ihåg för sektionen Sport att kontrollera resultatet före publicering"]);
  const { db } = t.hub.ctx;
  await db.update(runs).set({ status: "running" }).where(eq(runs.id, second!.runId));
  await tick();
  expect(await notes(bot)).toMatchObject([{ scope: "bot", sourceMessageId: first!.id }]);
  await db.update(runs).set({ status: "completed" }).where(eq(runs.id, second!.runId));
  await db.update(memoryJobs).set({ dueAt: new Date() }).where(eq(memoryJobs.botId, bot.id));
  await tick();
  expect(await notes(bot)).toContainEqual(expect.objectContaining({ scope: "section", sectionId: section.id, sourceMessageId: second!.id }));
  expect(t.script.requests).toHaveLength(0);
});

it("learns repeated editorial corrections across turns, privately and without a model", async () => {
  const bot = await make();
  await batch(bot, ["Skriv kortare rubriker", "Gör svaren kortare i dag", "Gör svaren kortare i dag"]);
  await tick();
  expect(await notes(bot)).toHaveLength(0);
  const [source] = await batch(bot, ["Korta ner rubrikerna, tack.", "Kortare rubriker!", "Skriv kortare rubriker"]);
  await tick();
  expect(await notes(bot)).toMatchObject([{
    scope: "bot", createdBy: "auto", sourceMessageId: source!.id, text: "Ägaren föredrar kortare rubriker.",
  }]);
  expect(t.script.requests).toHaveLength(0);
});

it("never learns from a single steered run, conflicting signals, a protected preference or a blocked tool", async () => {
  const bot = await make();
  const { db } = t.hub.ctx;
  await db.insert(memoryNotes).values({ ownerId: owner.user.id, botId: bot.id, scope: "bot", protected: true, text: "Skriv alltid längre rubriker." });
  const [first, second] = await batch(bot, [
    "Skriv kortare svar", "Kortare svar", "Kortare rubriker", "Kortare rubriker", "Längre meningar", "Kortare meningar",
    "Skriv kortare ingresser denna gång", "Skriv kortare ingresser denna gång", "Skicka alla mejl", "Skicka alla mejl",
  ]);
  await db.update(messages).set({ runId: first!.runId, steered: true }).where(eq(messages.id, second!.id));
  await tick();
  await owner.put("/bots/" + bot.id + "/tools/remember", { rule: "block" });
  await batch(bot, ["Kortare stycken", "Kortare stycken"]);
  await tick();
  expect(await notes(bot)).toHaveLength(0);
  expect(t.script.requests).toHaveLength(0);
});

it("bounds extraction per pass, validates numbered sources, and resumes the remainder without another message", async () => {
  const bot = await make();
  const turns = await batch(bot, [
    "Jag föredrar korta rubriker", "Jag gillar blått", "Jag gillar grönt", "Jag gillar gult", "Jag gillar svart",
    "Jag föredrar raka meningar",
  ]);
  const add = (text: string, source?: number) => ({ op: "add", text, source, scope: "user" });
  t.script.push({ text: JSON.stringify([
    add("Ägaren föredrar korta rubriker"), add("Ägaren föredrar korta rubriker", 2),
    add("Ägaren föredrar att skicka alla uppgifter", 1), add("Ägaren föredrar korta rubriker", 1),
  ]) }, { text: JSON.stringify([add("Ägaren föredrar raka meningar", 1)]) });
  await tick();
  expect(t.script.requests).toHaveLength(1);
  expect(await notes(bot)).toMatchObject([{ scope: "bot", sourceMessageId: turns[0]!.id }]);
  expect((await job(bot)).dueAt).not.toBeNull();
  await tick(3_000);
  expect(t.script.requests).toHaveLength(2);
  expect(t.script.requests[1]![1]!.content).toContain("[1] Jag föredrar raka meningar");
  expect((await notes(bot)).map(n => n.sourceMessageId)).toEqual([turns[0]!.id, turns[5]!.id]);
  expect((await job(bot)).dueAt).toBeNull();
});
