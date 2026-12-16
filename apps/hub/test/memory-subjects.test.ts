import { expect, it } from "vitest";
import { memoryNotes } from "../src/db/schema.js";
import { memorySubjects, notesForPrompt } from "../src/services/memory.js";
import { startHub } from "./support/harness.js";

it("keeps the end of long instructions, skips broad task words and bounds SQL search terms", () => {
  const subjects = memorySubjects("Skriv en artikel " + "underlag ".repeat(600) + " om Örnsköldsvik".normalize("NFD"));
  expect(subjects).toEqual(["örnsköldsvik"]);
  expect(memorySubjects("Företag1 Företag2 Företag3 Företag4 Företag5 Företag6 Företag7")).toHaveLength(6);
});

it("keeps publication context out of general link rules without losing named subjects or ordinary editorial recall", async () => {
  const t = await startHub();
  try {
    const owner = await t.login("Kristoffer");
    const { id: botId } = await owner.createBot(t, { smartMemory: true });
    const ownerId = owner.user.id;
    const bot = { ownerId, botId, scope: "bot" as const, createdBy: "auto" as const };
    const links = "Utgående länkar märks med nofollow.";
    const byline = "Inför publicering ska skribent och byline kontrolleras.";
    const person = "Selma ansvarar för lanseringar.";
    await t.hub.ctx.db.insert(memoryNotes).values([
      { ...bot, text: links }, { ...bot, text: byline },
      { ownerId, scope: "user", createdBy: "auto", text: person },
    ]);
    const match = async (q: string, botOnly = false) => (await notesForPrompt(t.hub.ctx.db, {
      ownerId, botId, botOnly, smart: true, query: async () => q, maxTokens: 600,
    })).recalled.map(n => n.text);
    expect(await match("Behöver en länkpolicy inför publicering")).toEqual([links]);
    expect(await match("Vilka länkregler gäller vid publicering?", true)).toEqual([links]);
    expect(await match("Vad gäller inför publicering?")).toContain(byline);
    expect(await match("Vilken länkpolicy gäller för Selma inför publicering?")).toContain(person);
    expect(await match("Vilken länkpolicy gäller för Selma inför publicering?", true)).not.toContain(person);
  } finally { await t.close(); }
});

it("keeps exact company identities separate in the name and fallback paths, including Swedish spellings", async () => {
  const t = await startHub();
  try {
    const owner = await t.login("Kristoffer");
    const { id: botId } = await owner.createBot(t, { smartMemory: true });
    const ownerId = owner.user.id;
    const insert = (text: string) => ({ ownerId, botId, scope: "bot" as const, createdBy: "auto" as const, text });
    await t.hub.ctx.db.insert(memoryNotes).values([
      insert("Örnsköldsvik har möte kl. 12."), insert("Åmåls möte flyttas."), insert("Företag719 är ett annat bolag."),
      ...Array.from({ length: 60 }, (_, i) => insert("Skriv en artikel om annan verksamhet " + i)),
    ]);
    const match = async (q: string) => (await notesForPrompt(t.hub.ctx.db, {
      ownerId, botId, botOnly: true, smart: true, query: async () => q, maxTokens: 300,
    })).recalled.map(n => n.text);
    expect(await match("Skriv en artikel om Örnsköldsviks möte")).toEqual(["Örnsköldsvik har möte kl. 12."]);
    expect(await match("Skriv en artikel om Åmål")).toEqual(["Åmåls möte flyttas."]);
    expect(await match("Företag71")).toEqual([]);
  } finally { await t.close(); }
});
