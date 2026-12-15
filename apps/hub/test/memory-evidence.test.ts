import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { bots, memoryNotes, messages, runs } from "../src/db/schema.js";
import { editOwnNote, listNotes, notesForPrompt, noteTokens } from "../src/services/memory.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub, owner: Client;
beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Kristoffer");
});
afterAll(() => t.close());

it("counts only private answer votes, rechecks corrections, feedback changes and disabling, and never saves note text", async () => {
  const { db } = t.hub.ctx;
  const { id: botId } = await owner.createBot(t, { smartMemory: true });
  const ownerId = owner.user.id;
  const note = { ownerId, scope: "bot" as const, botId, createdBy: "auto" as const };
  const [first] = await db.insert(memoryNotes).values({ ...note, text: "Vinterspel föredrar rött" }).returning();
  const evidence = async () => (await listNotes(db, ownerId, { botId })).find(n => n.id === first!.id)?.evidence;
  let last = "", answer = "";
  for (let i = 0; i < 3; i++) {
    t.script.push({ text: "Valet är rött." });
    last = (await owner.send(botId, "Vinterspel färg " + i)).runId!;
    expect((await owner.waitForRun(last)).status).toBe("completed");
    const [run] = await db.select().from(runs).where(eq(runs.id, last));
    expect(run?.memorySelection).toMatchObject({ ownerId, recalled: [first!.id], linked: [] });
    expect(JSON.stringify(run?.memorySelection)).not.toContain("Vinterspel");
    const output = await db.select().from(messages).where(eq(messages.runId, last));
    if (!i) {
      // Earlier progress updates must not count as a vote for the final answer.
      const [early] = await db.insert(messages).values({ runId: last, senderType: "bot", senderBotId: botId,
        threadId: run!.threadId, text: "Jag kollar", createdAt: new Date(Date.now() - 60000) }).returning();
      await owner.post(`/messages/${early!.id}/feedback`, { rating: "up" });
      expect((await evidence())?.up).toBe(0);
    }
    answer = output.find(m => m.senderType === "bot")!.id;
    expect((await owner.post(`/messages/${answer}/feedback`, { rating: "up" })).body.message.feedback.rating).toBe("up");
    expect((await evidence())?.prioritized).toBe(i === 2);
  }
  expect(await evidence()).toEqual({ supplied: 3, up: 3, down: 0, corrected: 0, prioritized: true, linked: 0 });
  expect((await listNotes(db, ownerId, {})).find(n => n.id === first!.id)?.evidence).toBeUndefined();
  // Only one note fits. Three independent votes can give the older match priority.
  await db.insert(memoryNotes).values({ ...note, text: "Vinterspel föredrar gult" });
  const best = async () => (await notesForPrompt(db, {
    ownerId, botId, botOnly: false, smart: true, maxTokens: 85, query: async () => "Vinterspel",
  })).recalled.map(n => n.text);
  expect(await best()).toEqual([first!.text]);
  await db.update(runs).set({ checkStatus: "corrected" }).where(eq(runs.id, last));
  expect(await evidence()).toMatchObject({ corrected: 1, prioritized: false });
  expect(await best()).toEqual(["Vinterspel föredrar gult"]);
  await owner.post(`/messages/${answer}/feedback`, { rating: "down", comment: "Gult" });
  expect(await evidence()).toMatchObject({ up: 2, down: 1, supplied: 3, prioritized: false });
  await db.update(bots).set({ smartMemory: false }).where(eq(bots.id, botId));
  expect(await evidence()).toBeUndefined();
  await db.update(bots).set({ smartMemory: true }).where(eq(bots.id, botId));
  expect((await evidence())?.supplied).toBe(3);
  await editOwnNote(t.hub.ctx, ownerId, first!.id, { text: "Vinterspel föredrar grönt" });
  expect(await evidence()).toBeUndefined();
});

it("links just one extra shared note across bots, with a live audience check and no private, personal or expired targets", async () => {
  const { db } = t.hub.ctx;
  const a = await owner.createBot(t, { smartMemory: true }), b = await owner.createBot(t, {});
  const ownerId = owner.user.id;
  const shared = { ownerId, scope: "company" as const, createdBy: "auto" as const, createdByBotId: b.id };
  const [seed, link] = await db.insert(memoryNotes).values([
    { ...shared, createdByBotId: a.id, text: "Vinterfestivalen hålls vid Storsjön" },
    { ...shared, text: "Storsjön har isbana vid Karlsviken" },
    { ...shared, text: "Karlsviken har ett kafé" },
    { ...shared, text: "Storsjön privat", botId: b.id, scope: "bot" },
    { ...shared, text: "Storsjön ägarinfo", scope: "user" },
    { ...shared, text: "Storsjön hemlig", scope: "section" },
    { ...shared, text: "Storsjön utgånget", expiresAt: new Date(1) },
    { ...shared, text: "Storsjön samma bot", createdByBotId: a.id },
  ]).returning();
  const params = { ownerId, botId: a.id, botOnly: false, smart: true, maxTokens: 900, query: async () => "Vinterfestivalen" };
  const chosen = await notesForPrompt(db, params);
  expect(chosen.recalled.map(n => n.id).sort()).toEqual([seed!.id, link!.id].sort());
  expect(chosen.linkedIds).toEqual([link!.id]);
  expect((await notesForPrompt(db, { ...params, botOnly: true })).recalled).toEqual([]);
  await db.update(memoryNotes).set({ archivedAt: new Date() }).where(eq(memoryNotes.id, link!.id));
  expect((await notesForPrompt(db, params)).linkedIds).toEqual([]);
});

it("reserves room for task matches even with a large protected profile, respecting the total budget", async () => {
  const bot = await owner.createBot(t, { smartMemory: true });
  const { db } = t.hub.ctx;
  const row = { ownerId: owner.user.id, botId: bot.id, scope: "bot" as const };
  await db.insert(memoryNotes).values([
    { ...row, protected: true, text: "Fast regel ".repeat(24) },
    { ...row, createdBy: "auto", text: "Smultron odlas på sommaren" },
  ]);
  const chosen = await notesForPrompt(db, { ...row, botOnly: true, smart: true, maxTokens: 150, query: async () => "Smultron" });
  expect(chosen.profile[0]?.protected).toBe(true);
  expect(chosen.recalled[0]?.text).toContain("Smultron");
  expect([...chosen.profile, ...chosen.recalled].reduce((s, n) => s + noteTokens(n), 0)).toBeLessThanOrEqual(150);
});
