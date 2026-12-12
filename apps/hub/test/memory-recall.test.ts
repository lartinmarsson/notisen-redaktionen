import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { memoryNotes } from "../src/db/schema.js";
import { MAX_RECALLED_NOTES, noteTokens, pickProfile, recallNotes } from "../src/services/memory.js";
import type { MemoryRow } from "../src/services/serialize.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** M2: a small profile is always in the prompt; past it, the notes that match the task are searched up. */
let t: TestHub;
let martin: Client;
let fredrik: Client;

const DAY = 86_400_000;
const daysAgo = (d: number) => new Date(Date.now() - d * DAY);
const HEADER = "Fler anteckningar ur minnet som kan gälla uppgiften:";

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  // The suite shares one database: the owners' notes from other files would count toward the profile here.
  await t.hub.ctx.db
    .delete(memoryNotes)
    .where(and(inArray(memoryNotes.ownerId, [martin.user.id, fredrik.user.id]), eq(memoryNotes.scope, "user")));
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

async function addNote(
  ownerId: string,
  note: { text: string; botId?: string; createdBy?: "auto" | "request"; at?: Date; replacedById?: string },
): Promise<MemoryRow> {
  const [row] = await t.hub.ctx.db
    .insert(memoryNotes)
    .values({
      ownerId,
      scope: note.botId ? "bot" : "user",
      botId: note.botId ?? null,
      text: note.text,
      createdBy: note.createdBy ?? "auto",
      createdAt: note.at ?? new Date(),
      replacedById: note.replacedById ?? null,
    })
    .returning();
  return row!;
}

/** The system prompt of the first model call for one message. */
async function systemFor(c: Client, botId: string, text: string): Promise<string> {
  t.script.reset();
  t.script.push({ text: "Ok." });
  await c.waitForRun((await c.send(botId, text)).runId!);
  return t.script.requests[0]![0]!.content as string;
}

describe("memory profile and recall (M2)", () => {
  it("few notes: all of them are in the prompt as before, nothing is searched", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const a = await addNote(martin.user.id, { text: "Bevakar Kiruna kommun", botId: bot.id });
    const b = await addNote(martin.user.id, { text: "Skriver korta notiser", botId: bot.id });
    const sys = await systemFor(martin, bot.id, "Hej");
    expect(sys).toContain(`Ditt eget minne:\n- [id: ${a.id}] Bevakar Kiruna kommun`);
    expect(sys).toContain(`[id: ${b.id}] Skriver korta notiser`);
    expect(sys).not.toContain(HEADER);
  });

  it("many notes: the profile plus at most 15 notes that match the task; never superseded or another owner's", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const fBot = await fredrik.createBot(t, { selfCheck: "off" });
    // Newest automatic notes: more than the profile holds.
    for (let i = 0; i < 60; i++) {
      await addNote(martin.user.id, { text: `Fyllnad ${i}: en anteckning om väder, vind och fjäll som inte gäller frågan.`, botId: bot.id, at: daysAgo(i) });
    }
    for (let i = 0; i < 20; i++) {
      await addNote(martin.user.id, { text: `Matchen ${i} i tennisturneringen spelas på bana ${i}.`, botId: bot.id, at: daysAgo(100 + i) });
    }
    // An old note the owner asked for: in the profile before the newer automatic ones.
    const asked = await addNote(martin.user.id, { text: "Martin vill ha korta svar.", createdBy: "request", at: daysAgo(400) });
    const lund = await addNote(martin.user.id, { text: "Martin har flyttat till Lund.", at: daysAgo(300) });
    await addNote(martin.user.id, { text: "Martin bor i Malmö och flyttade dit 2020.", at: daysAgo(500), replacedById: lund.id });
    await addNote(fredrik.user.id, { text: "Fredrik flyttade till Umeå." });
    await addNote(fredrik.user.id, { text: "Matchen i tennisturneringen är Fredriks.", botId: fBot.id });

    const sys = await systemFor(martin, bot.id, "Vilka tider spelar jag i tennisturneringen?");
    expect(sys).toContain(`[id: ${asked.id}] Martin vill ha korta svar.`);
    expect(sys).toContain("Fyllnad 0:");
    expect(sys).not.toContain("Fyllnad 59:");
    const [profilePart, tail] = sys.split(HEADER);
    expect(tail).toBeDefined();
    const recalled = tail!.split("\n").filter((l) => l.startsWith("- [id: "));
    expect(recalled).toHaveLength(MAX_RECALLED_NOTES);
    expect(recalled.every((l) => l.includes("i tennisturneringen"))).toBe(true);
    // Same rank: the newest win (mild recency boost).
    expect(tail).toContain("Matchen 0 i");
    expect(tail).not.toContain("Matchen 19 i");
    expect(profilePart).not.toContain("tennisturneringen");
    // The profile stays within the budget (about 1 500 tokens).
    const profileIds = [...profilePart!.matchAll(/\[id: ([0-9a-f-]+)\]/g)].map((m) => m[1]!);
    const rows = await t.hub.ctx.db.select().from(memoryNotes).where(inArray(memoryNotes.id, profileIds));
    expect(rows.reduce((s, n) => s + noteTokens(n), 0)).toBeLessThanOrEqual(t.hub.ctx.config.memoryProfileTokens);
    expect(sys).not.toContain("Fredriks.");
    expect(sys).not.toContain(lund.id);

    // Swedish stemming: "flyttade" finds "flyttat"; the replaced note and Fredrik's never.
    const moved = await systemFor(martin, bot.id, "När flyttade jag?");
    expect(moved.split(HEADER)[1]).toContain(`[id: ${lund.id}] Martin har flyttat till Lund.`);
    expect(moved).not.toContain("Malmö");
    expect(moved).not.toContain("Umeå");

    // Fredrik's bot asking the same gets none of Martin's notes (U-04).
    const other = await systemFor(fredrik, fBot.id, "När flyttade jag till tennisturneringen?");
    expect(other).not.toContain("Martin har flyttat");
    expect(other).not.toContain("Matchen 0 i");
    expect(other).toContain("Fredrik flyttade till Umeå.");
  });

  it("recall keeps the permissions: another bot gets the owner's notes only, botOnly none of them", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const sibling = await martin.createBot(t, { selfCheck: "off" });
    const own = await addNote(martin.user.id, { text: "Seglingen på Vättern börjar i maj.", botId: bot.id });
    const user = await addNote(martin.user.id, { text: "Martin seglar på Vättern varje sommar." });
    const db = t.hub.ctx.db;
    const ids = (rows: MemoryRow[]) => rows.map((r) => r.id).sort();
    expect(ids(await recallNotes(db, martin.user.id, bot.id, "seglingen vättern", { exclude: [], botOnly: false }))).toEqual(ids([own, user]));
    expect(ids(await recallNotes(db, martin.user.id, sibling.id, "seglingen vättern", { exclude: [], botOnly: false }))).toEqual([user.id]);
    expect(ids(await recallNotes(db, martin.user.id, bot.id, "seglingen vättern", { exclude: [], botOnly: true }))).toEqual([own.id]);
    expect(await recallNotes(db, fredrik.user.id, bot.id, "seglingen vättern", { exclude: [], botOnly: false })).toEqual([]);
    expect(ids(await recallNotes(db, martin.user.id, bot.id, "seglingen vättern", { exclude: [own.id], botOnly: false }))).toEqual([user.id]);
    // Compounds: "tennis" is found inside "tennisklubben" (a word of five letters or more).
    const club = await addNote(martin.user.id, { text: "Tränar i tennisklubben på tisdagar.", botId: bot.id });
    expect(ids(await recallNotes(db, martin.user.id, bot.id, "tennis", { exclude: [], botOnly: false }))).toEqual([club.id]);
    // Only common words: nothing.
    expect(await recallNotes(db, martin.user.id, bot.id, "och det", { exclude: [], botOnly: false })).toEqual([]);
  });

  it("pickProfile: all while they fit; otherwise the owner's requests first, then the newest", () => {
    const n = (id: string, createdBy: "auto" | "request", text = "x".repeat(200)) => ({ id, createdBy, text }) as MemoryRow;
    const notes = [n("a", "request"), n("b", "auto"), n("c", "auto"), n("d", "auto")];
    expect(pickProfile(notes, 10_000)).toEqual({ profile: notes, complete: true });
    // Each note is 70 tokens: three fit in 210.
    const { profile, complete } = pickProfile(notes, 210);
    expect(complete).toBe(false);
    expect(profile.map((p) => p.id)).toEqual(["a", "c", "d"]);
  });
});
