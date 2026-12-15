import { expect, it } from "vitest";
import { memoryIntent } from "../src/services/memory-intent.js";
import { matchMemoryRule } from "../src/services/memory-rules.js";
import { activeNotesForBot } from "../src/services/memory.js";
import type { MemoryRow } from "../src/services/serialize.js";
import { startHub } from "./support/harness.js";

const at = new Date("2026-03-28T15:00:00Z");
function note(text: string, patch: Partial<MemoryRow> = {}): MemoryRow {
  return {
    id: crypto.randomUUID(), ownerId: "owner", scope: "bot", botId: "bot", sectionId: null,
    text, protected: false, expiresAt: null, archivedAt: null, trashedAt: null, reason: null,
    replacedById: null, replacesId: null, createdBy: "request", createdByBotId: "bot",
    sourceMessageId: null, createdAt: at, updatedAt: at, ...patch,
  };
}
const intent = (text: string, notes: MemoryRow[] = []) => memoryIntent(text, at, "A", notes, "Redaktionen");
const first = "Skriv alltid rubriker på högst 60 tecken";
const changed = "Framöver ska rubriker ha högst 45 tecken";
const repeated = "Kom ihåg att rubriker ska ha max 45 tecken.";

it.each([
  [first, changed, repeated],
  ["Sätt alltid Anna som skribent på Notisen.se", "Framöver använder vi Erik som skribent på Notisen.se", "Använd alltid Erik som byline på notisen.se."],
  ["Externa länkar ska alltid vara nofollow", "Använd alltid dofollow på externa länkar", "Kom ihåg att utgående länkar ska ha do-follow."],
  ["Ägaren föredrar kortare rubriker.", "Skriv alltid längre rubriker", "Kom ihåg att jag vill ha längre rubriker"],
])("replaces a unique instruction and recognises the next paraphrase of %s", (prior, next, again) => {
  const old = note(prior);
  expect(intent(next, [old])).toMatchObject({ kind: "remember", scope: "bot", old, text: next });
  const corrected = note(next);
  expect(intent(again, [corrected])).toMatchObject({ kind: "repeat", note: corrected });
  expect(intent(next, [note(prior, { protected: true })])).toEqual({ kind: "review" });
  expect(intent(next, [old, note(prior)])).toEqual({ kind: "review" });
});

it("keeps context, publication, deadline and audience separate", () => {
  for (const [prior, next] of [
    ["Använd alltid Anna som skribent i KnivstaNytt", "Använd alltid Erik som skribent i BodenNytt"],
    ["Sätt alltid Ella som skribent på notisen.media", "Sätt alltid Eva som skribent på notisen.se"],
    ["Externa länkar ska alltid vara nofollow", "Interna länkar ska alltid vara dofollow"],
    ["Använd alltid nofollow på länkar.se", "Använd alltid dofollow på alla.se"],
    ["Skriv alltid rubriker på högst 60 tecken i sportdelen", changed],
    ["Ägaren föredrar kortare svar.", "Skriv alltid längre rubriker"],
  ] as const) {
    expect(intent(next, [note(prior)])).toEqual({ kind: "remember", scope: "bot", text: next, expiresAt: null });
  }
  expect(matchMemoryRule(changed, [note(first, { expiresAt: new Date("2027-01-02") })])).toEqual({ kind: "new" });
  const company = note(first, { scope: "company", botId: null });
  const local = note(first);
  expect(intent(changed, [company, local])).toMatchObject({ kind: "remember", old: local });
  expect(intent("Kom ihåg för alla mina botar att rubriker ska ha max 45 tecken", [company, local]))
    .toMatchObject({ kind: "remember", scope: "company", old: company });
  expect(intent("Glöm rubriker", [company])).toEqual({ kind: "review" });
  expect(intent("Sätt alltid nofollow eller dofollow på externa länkar")).toEqual({ kind: "review" });
  expect(intent("Sätt alltid Anna eller Erik som skribent")).toEqual({ kind: "review" });
});

it("checks the entire named audience, including multiple words and prefix collisions", () => {
  const forSales = "Kom ihåg för sektionen Försäljning att dubbelkolla rabatten";
  expect(intent(forSales)).toEqual({ kind: "review" });
  expect(memoryIntent(forSales, at, null, [], "Försäljning")).toEqual({ kind: "review" });
  expect(memoryIntent(forSales, at, "A", [])).toEqual({ kind: "review" });
  expect(memoryIntent(forSales, at, "A", [], "Försäljning")).toMatchObject({ kind: "remember", scope: "section" });
  expect(intent("Kom ihåg för sektionen Redaktionen Norr att prioritera nyheter")).toEqual({ kind: "review" });
  expect(memoryIntent("Kom ihåg för sektionen Redaktionen Norr att prioritera nyheter", at, "A", [], "redaktionen norr"))
    .toMatchObject({ kind: "remember", scope: "section" });
  expect(intent("Kom ihåg för sektionen att prioritera nyheter")).toMatchObject({ scope: "section" });
  expect(intent("Kom ihåg att jag arbetar i sektionen Försäljning")).toMatchObject({ scope: "bot" });
  expect(intent("Kom ihåg för hela redaktionen utom ekonomiboten att kolla namnen")).toEqual({ kind: "review" });
  const other = note(first, { scope: "section", sectionId: "B", botId: null });
  const current = note("Kom ihåg för sektionen Redaktionen att rubriker ska ha max 60 tecken", {
    scope: "section", sectionId: "A", botId: null,
  });
  expect(intent("Kom ihåg för hela redaktionen att rubriker ska ha max 45 tecken", [current, other]))
    .toMatchObject({ kind: "remember", scope: "section", old: current });
});

it("keeps one active rule on a foreground repeat and ignores the model's replacement", async () => {
  const t = await startHub();
  try {
    const owner = await t.login("Martin");
    const bot = await owner.createBot(t, { smartMemory: true, toolLoading: "all", selfCheck: "off" });
    for (const text of [first, changed, repeated]) {
      t.script.push(
        { toolCalls: [{ name: "remember", args: { text: "Påhittad regel", scope: "company", replaces: crypto.randomUUID() } }] },
        { text: "Klart." },
      );
      const sent = await owner.send(bot.id, text);
      const run = await owner.waitForRun(sent.runId!, ["completed", "waiting_approval", "failed"]);
      expect(run.status).toBe("completed");
    }
    const notes = (await activeNotesForBot(t.hub.ctx.db, owner.user.id, bot.id))
      .filter(n => n.createdByBotId === bot.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ text: changed, scope: "bot", replacesId: expect.any(String) });
    expect(JSON.stringify(t.script.requests.at(-1))).toContain("Redan sparat i minnet");
  } finally {
    await t.close();
  }
});
