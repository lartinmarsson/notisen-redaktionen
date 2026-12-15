import { MemoryNoteSchema, MemoryResponseSchema, type MemoryScope, type MemoryState } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { bots, memoryNotes, messages } from "../src/db/schema.js";
import { activeNotesForBot, archiveNote, findActiveNote, recallNotes, runMemoryMaintenance, saveNote } from "../src/services/memory.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub, owner: Client, other: Client;
beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Martin");
  other = await t.login("Fredrik");
});
afterAll(() => t.close());

async function add(botId: string, text: string, scope: MemoryScope = "bot", protect = false) {
  const res = await owner.post("/memory", { botId, scope, text, protected: protect });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return MemoryNoteSchema.parse(res.body.note);
}
async function notes(botId: string, state: MemoryState = "active") {
  return MemoryResponseSchema.parse((await owner.get(`/memory?botId=${botId}&state=${state}`)).body).notes;
}

it("uses the current owned section and never shares company or section notes across accounts", async () => {
  const { db } = t.hub.ctx;
  const a = await owner.createBot(t), b = await owner.createBot(t), c = await other.createBot(t);
  const section = (await owner.post("/bot-sections", { name: "Minnesvård " + a.id.slice(0, 8) })).body.section;
  expect((await owner.post("/memory", { botId: a.id, text: "Test", scope: "section" })).status).toBe(400);
  for (const bot of [a, b]) await owner.patch(`/bots/${bot.id}`, { sectionId: section.id });
  const group = await add(a.id, "Rödhakeprovet i sektionen", "section");
  expect((await owner.post("/memory", {
    botId: a.id, text: "Gamla sektionen", scope: "section", expectedSectionId: b.id,
  })).status).toBe(409);
  const company = await add(a.id, "Rödhakeprovet på företaget", "company");
  expect(group).toMatchObject({ sectionId: section.id, botId: null, createdBy: "manual" });
  expect((await notes(b.id)).map(n => n.id)).toEqual(expect.arrayContaining([group.id, company.id]));
  const recall = (botOnly: boolean) => recallNotes(db, owner.user.id, b.id, "Rödhakeprovet", { exclude: [], botOnly });
  expect(await recall(true)).toHaveLength(0);
  expect(await recall(false)).toHaveLength(2);
  expect(await activeNotesForBot(db, owner.user.id, c.id)).toEqual([]);
  expect((await other.get(`/memory?botId=${c.id}`)).body.notes).not.toContainEqual(expect.objectContaining({ id: company.id }));
  expect((await other.patch(`/memory/${company.id}`, { action: "trash" })).status).toBe(404);
  expect((await owner.patch(`/memory/${group.id}`, { scope: "bot", botId: c.id })).status).toBe(404);
  await owner.patch(`/bots/${b.id}`, { sectionId: null });
  expect((await recall(false)).map(n => n.id)).toEqual([company.id]);
  await owner.del(`/memory/${company.id}`);
  await owner.del(`/bot-sections/${section.id}`);
  expect((await notes(a.id)).some(n => n.id === group.id)).toBe(false);
  const orphan = MemoryResponseSchema.parse((await owner.get("/memory?state=archived")).body)
    .notes.find(n => n.id === group.id);
  expect(orphan).toMatchObject({ orphaned: true, sectionId: section.id });
  expect((await owner.patch(`/memory/${group.id}`, { action: "restore" })).status).toBe(400);
  const moved = await owner.patch(`/memory/${group.id}`, { action: "restore", scope: "bot", botId: a.id });
  expect(moved.body.note).toMatchObject({ sectionId: null, botId: a.id, orphaned: false });
});

it("keeps revisions, restores a copy without overwriting later work, and hides old trash without purging", async () => {
  const { db } = t.hub.ctx;
  const bot = await owner.createBot(t);
  const n = await add(bot.id, "Höst");
  const url = `/memory/${n.id}`;
  const edited = (await owner.patch(url, { text: "Vinter", expectedUpdatedAt: n.updatedAt })).body.note;
  expect(edited.id).toBe(n.id);
  expect((await owner.patch(url, { text: "Vår", expectedUpdatedAt: n.updatedAt })).status).toBe(409);
  expect((await owner.patch(url, { action: "trash", expectedUpdatedAt: n.updatedAt })).status).toBe(409);
  const history = (await notes(bot.id, "history")).find(row => row.replacedById === n.id)!;
  expect(history).toMatchObject({ id: edited.replacesId, text: "Höst" });
  expect((await owner.patch(`/memory/${history.id}`, { text: "Fel" })).status).toBe(409);
  const restored = await owner.patch(`/memory/${history.id}`, { action: "restore" });
  expect(restored.body.note.id).not.toBe(n.id);
  expect((await notes(bot.id)).map(row => row.text)).toEqual(expect.arrayContaining(["Höst", "Vinter"]));
  await owner.patch(url, { action: "archive", expectedUpdatedAt: edited.updatedAt });
  expect(await findActiveNote(db, n.id)).toBeUndefined();
  expect((await notes(bot.id, "archived")).map(row => row.id)).toContain(n.id);
  await owner.patch(url, { action: "restore" });
  expect((await owner.del(url)).status).toBe(200);
  expect((await notes(bot.id, "trash")).map(row => row.id)).toContain(n.id);
  expect((await owner.patch(url, { action: "restore" })).body.note.trashedAt).toBeNull();
  await owner.del(url);
  await db.update(memoryNotes).set({ trashedAt: new Date(Date.now() - 31 * 86400_000) }).where(eq(memoryNotes.id, n.id));
  expect((await notes(bot.id, "trash")).map(row => row.id)).not.toContain(n.id);
  expect((await owner.patch(url, { action: "restore" })).status).toBe(404);
  await runMemoryMaintenance(t.hub.ctx);
  expect(await db.select().from(memoryNotes).where(eq(memoryNotes.id, n.id))).toHaveLength(1);
});

it("enforces deadlines before maintenance and never prunes a protected copy", async () => {
  const app = t.hub.ctx;
  const bot = await owner.createBot(t);
  const a = await add(bot.id, "Veckobladsprovet");
  const b = await add(bot.id, a.text, "bot", true);
  const c = await add(bot.id, a.text, "bot", true);
  const active = async () => (await notes(bot.id)).filter(n => n.text === a.text).map(n => n.id).sort();
  await runMemoryMaintenance(app);
  expect(await active()).toHaveLength(3);
  await app.db.update(bots).set({ smartMemory: true }).where(eq(bots.id, bot.id));
  await runMemoryMaintenance(app);
  expect(await active()).toEqual([b.id, c.id].sort());
  expect((await notes(bot.id, "archived")).find(n => n.id === a.id)?.reason).toMatch(/dubblett/i);
  for (const note of [b, await add(bot.id, "Kortlivat")]) {
    await app.db.update(memoryNotes).set({ expiresAt: new Date(Date.now() - 10000) }).where(eq(memoryNotes.id, note.id));
    expect(await findActiveNote(app.db, note.id)).toBeUndefined();
    expect((await notes(bot.id, "archived")).find(n => n.id === note.id)?.reason).toContain("gått ut");
    await runMemoryMaintenance(app);
    const restored = await owner.patch(`/memory/${note.id}`, { action: "restore" });
    expect(restored.body.note).toMatchObject({ protected: note.protected, expiresAt: null, archivedAt: null });
  }
});

it("serializes concurrent writes, retains provenance and prevents stale, protected or cross-scope bot edits", async () => {
  const app = t.hub.ctx;
  const bot = await owner.createBot(t);
  const [message] = await app.db.insert(messages).values({
    threadId: bot.threadId, senderType: "user", senderUserId: owner.user.id, text: "Min källa",
  }).returning();
  const input = {
    ownerId: owner.user.id, botId: bot.id, createdBy: "request" as const, scope: "bot" as const,
    text: "Original", sourceMessageId: message!.id,
  };
  const [old, same] = await Promise.all([saveNote(app, input), saveNote(app, { ...input, createdBy: "auto" })]);
  expect(old.id).toBe(same.id);
  await expect(saveNote(app, { ...input, old, scope: "user" })).rejects.toMatchObject({ statusCode: 409 });
  const race = await Promise.allSettled(["Ny 1", "Ny 2"].map(text => saveNote(app, { ...input, old, text })));
  expect(race.filter(r => r.status === "fulfilled")).toHaveLength(1);
  await expect(saveNote(app, { ...input, createdBy: "auto" })).rejects.toMatchObject({ statusCode: 409 });
  expect((await notes(bot.id, "history")).find(n => n.id === old.id)?.sourceExcerpt).toBe("Min källa");
  const next = (await activeNotesForBot(app.db, owner.user.id, bot.id)).find(n => n.replacesId === old.id)!;
  await owner.patch(`/memory/${next.id}`, { text: "Manuell" });
  expect(await archiveNote(app, next, "Gammal", bot.id)).toBe(false);
  await owner.patch(`/memory/${next.id}`, { protected: true });
  const locked = (await findActiveNote(app.db, next.id))!;
  await expect(saveNote(app, { ...input, old: locked, text: "Fel" })).rejects.toMatchObject({ statusCode: 409 });
  expect(await archiveNote(app, locked, "Glömd", bot.id)).toBe(false);
  expect((await findActiveNote(app.db, next.id))?.text).toBe("Manuell");
});
