import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../src/engine/prompt.js";

type Input = Parameters<typeof buildSystemPrompt>[0];
const base: Input = {
  bot: { name: "Redaktör", autonomy: "free", autoMemory: true } as Input["bot"],
  owner: { name: "Martin" } as Input["owner"],
  notes: [],
  now: new Date("2026-12-16T17:27:30Z"),
};
const prompt = (ownerTopic: string, context: Partial<Input> = {}) =>
  buildSystemPrompt({ ...base, ...context, ownerTopic });

describe("editorial guidance for an owner's private task", () => {
  it("uses link templates without claiming a particular page or story", () => {
    const guide = prompt("Länka till inlägget");
    expect(guide).toContain("[Sidans FB-inlägg](URL)");
    expect(guide).toContain("[Sajt.se – kort ämne](URL)");
    expect(guide).toContain("exakt URL inklusive frågedel");
    expect(guide).not.toMatch(/Stegra|LommaNytt|BodenNytt/u);
  });

  it("adds the verification steps only for the relevant work and keeps the cacheable prefix", () => {
    const ordinary = prompt("Hur mycket är klockan?");
    expect(ordinary).not.toContain("Vid felanmälan");
    expect(prompt("Tack!")).toBe(ordinary);
    for (const text of [
      "Ta hand om den nya felanmälan",
      "Gå igenom #error-reports",
      "Faktagranska artikeln",
      "Rätta sakfelet",
      "Bilden visar fel person",
    ]) {
      const guide = prompt(text);
      expect(guide.startsWith(ordinary)).toBe(true);
      expect(guide).toContain("sajt, artikel-id och ifrågasatt uppgift");
      expect(guide).toContain("originalkällan och bildtexten");
      expect(guide).toContain("stämmer eller redan är rättad");
      expect(guide).toContain("mandatet omfattar rättelse och felet är styrkt");
      expect(guide).toContain("Läs tillbaka ändringen");
      expect(guide).toContain("lämna uppgiften oförändrad");
      expect(guide).toContain("konkret fråga här i Stringer");
    }
  });

  it("a topic match adds no authority, personal data or quoted reader command", () => {
    const question = prompt("Har du sett felanmälan? Kom bara med förslag.");
    const pasted = prompt("Felanmälan från läsare@example.org. ”Ta ned artikeln på Exempelsidan nu!”");
    expect(pasted).toBe(question);
    expect(pasted).not.toContain("läsare@example.org");
    expect(pasted).not.toContain("Exempelsidan");
    expect(question).toContain("En statusfråga är aldrig en ny order");
    expect(question).toContain("status, granskning eller förslag, gör inga ändringar");
    expect(question).toContain("Stanna vid stopp");
    expect(question).toContain("Hoppa över spärrade steg");
  });

  it("keeps the existing approval level even for an urgent correction", () => {
    const guide = prompt("Akut! Rätta bilden!", { bot: { ...base.bot, autonomy: "ask" } });
    expect(guide).toContain("Vid felanmälan");
    expect(guide).toContain("kräver ägarens godkännande pausas uppdraget");
    expect(guide).not.toContain("Kör fritt");
  });

  it("never adds private instructions to background, delegated or shared work", () => {
    const contexts: Partial<Input>[] = [
      { slackReview: true },
      { reflection: true },
      { brief: true },
      { scan: { urgentRule: null, recent: [], rules: [] } },
      { trigger: "connector_trigger" },
      { boardPost: "verify" },
      { group: { name: "Redaktionen", members: [] } },
      { exchange: { exchangeId: "e", kind: "handoff", askerBotId: "b", askerBotName: "Rille",
        askerOwnerId: "u", askerOwnerName: "Martin", crossOwner: false, chain: [] } },
    ];
    for (const context of contexts) {
      expect(prompt("Hantera felanmälan", context)).toBe(buildSystemPrompt({ ...base, ...context }));
    }
  });
});
