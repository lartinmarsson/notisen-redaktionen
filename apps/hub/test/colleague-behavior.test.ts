import { describe, expect, it } from "vitest";
import { articleReaders, buildSystemPrompt } from "../src/engine/prompt.js";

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
  it("uses the owner's own team for direct work without extending this to incoming events or other modes", () => {
    const topic = "Kontrollera kommentaren med juridik.";
    const directory = "Lalle – Legal";
    const auto = prompt(topic, { directory });
    expect(auto).toContain("direkt inom samma ägares team");
    expect(auto).not.toContain("Lämna bara över på uppdrag");
    expect(auto).toContain("först när du verifierat resultatet");
    expect(prompt(topic, { directory, trigger: "connector_trigger" })).not.toContain("direkt inom samma ägares team");
    expect(prompt(topic, { directory, bot: { ...base.bot, autonomy: "ask" } })).not.toContain("direkt inom samma ägares team");
  });

  it("uses the original article and full correspondence, never a search excerpt as proof", () => {
    const topic = "Finns det inte redan svar på mycket av dom frågorna i mailet eller i vår artikel vi redan gjort?";
    const guide = prompt(topic, { hasApps: true, webFetch: true, appHints: new Set(["read.hub", "read.gmail"]) });
    expect(articleReaders(topic)).toEqual(["hub", "gmail"]);
    expect(guide).toContain("Läs egna artiklar i CMS först");
    expect(guide).toContain("CMS bekräftar inte att webbsidan går att öppna");
    expect(guide).toContain("Föreslå bara obesvarade frågor");
    expect(guide).not.toContain("Känd webbplats? Läs direkt");
    expect(prompt(topic, { hasApps: true, trigger: "connector_trigger" })).not.toContain("hela den berörda tråden");
    expect(prompt(topic)).not.toContain("hela den berörda tråden");
  });

  it("selects only the relevant readers and does not include URL contents in instructions", () => {
    const local = "Läs https://knivstadirekt.se/fastigheter/projekt-123?ref=privat123";
    expect(articleReaders(local)).toEqual(["hub"]);
    expect(articleReaders("Läs vår artikel i hub.notisen.se")).toEqual(["hub"]);
    expect(articleReaders("Kolla https://notisen.se/riks/nyhet")).toEqual(["riks"]);
    expect(articleReaders("Kolla https://www.notisen.se/riks/nyhet")).toEqual(["riks"]);
    expect(articleReaders("Kolla https://teststad.notisen.se/lokalt/nyhet")).toEqual(["hub"]);
    expect(articleReaders(local + " och https://notisen.se/riks/nyhet")).toEqual(["hub", "riks"]);
    expect(articleReaders("Kolla https://nytt.se.example.org/ och https://notisen.se.example.org/")).toEqual([]);
    expect(articleReaders("Läs artikeln på https://example.org/a")).toEqual([]);
    expect(articleReaders("Skicka ett mejl")).toEqual([]);
    expect(prompt(local, { hasApps: true })).not.toContain("privat123");
  });

  it("uses link templates without claiming a particular page or story", () => {
    const guide = prompt("Länka till inlägget");
    expect(guide).toContain("sajtens riktiga domän");
    expect(guide).toContain(" – FB-inlägg");
    expect(guide).not.toContain("Sidans FB-inlägg");
    expect(guide).toContain("[FB-inlägg](URL)");
    expect(guide).toContain("exakt URL inklusive frågedel");
    expect(guide).not.toMatch(/Stegra|LommaNytt|BodenNytt/u);
  });

  it("only gives Facebook removal guidance on a relevant private task", () => {
    const text = "Ta bort det gamla inlägget på Notisens Facebooksida";
    const connected = { hasApps: true, appHints: new Set(["relay.get_post", "relay.unpublish_post"]) };
    expect(prompt(text, connected)).toContain("unpublish_post");
    expect(prompt(text, { hasApps: true })).not.toContain("unpublish_post");
    expect(prompt(text, { ...connected, trigger: "connector_trigger" })).not.toContain("unpublish_post");
    expect(prompt("Ligger Facebookinlägget kvar?", connected)).not.toContain("unpublish_post");
  });

  it("uses the last proposal for a short confirmation without assuming the subject or the apps", () => {
    for (const context of [{}, { hasApps: true }, { hasApps: true, appHints: new Set(["read.gmail"]) }]) {
      const guide = prompt("Ja, gör det", context);
      expect(guide).toContain("Knyt korta svar till den pågående dialogen");
      expect(guide).not.toMatch(/Relay|Rille|Notisen\.se|Facebook|articleId|direkt publiceringsorder/);
    }
    const connected = { hasApps: true, appHints: new Set(["relay.get_post", "relay.unpublish_post"]) };
    expect(prompt("Ja, gör det", connected)).not.toMatch(/Använd lästa uppgifter från Relay|unpublish_post/);
    expect(prompt("Ja, gör det", { trigger: "connector_trigger" })).not.toContain("Knyt korta svar");
  });

  it("selects source instructions by capability regardless of the bot's name", () => {
    const news = new Set(["read.riks", "riks.draft"]);
    const guide = prompt("Jämför vår artikel på notisen.se", { hasApps: true, appHints: news });
    expect(guide).toContain("Notisen.se skapar källrutan");
    expect(guide).not.toContain("Hub article");
    expect(prompt("Skriv ett förslag", { bot: { ...base.bot, name: "Ricke Riks" } })).not.toContain("Notisen.se skapar källrutan");
  });

  const editorial = { hasApps: true, appHints: new Set(["read.hub"]) };
  it("keeps ordinary support tickets and email away from editorial and social instructions", () => {
    const support = prompt("Ta hand om felanmälan på skrivaren", { hasApps: true, appHints: new Set(["read.gmail"]) });
    expect(support).not.toMatch(/artikel-id|rättelser inom|Notisen|Facebook|Relay|sajt, artikel/);
    const social = { hasApps: true, appHints: new Set(["relay.get_post", "relay.unpublish_post"]) };
    for (const text of ["Radera den markerade e-posten", "Ja, gör det", "Jämför posterna i bokföringen"]) {
      expect(prompt(text, social)).not.toMatch(/Relay|Facebook|unpublish_post/);
    }
  });

  it("adds the verification steps only for the relevant work and keeps the cacheable prefix", () => {
    const ordinary = prompt("Hur mycket är klockan?", editorial);
    expect(ordinary).not.toContain("Vid felanmälan");
    expect(prompt("Tack!", editorial)).toBe(ordinary);
    for (const text of [
      "Ta hand om den nya felanmälan",
      "Gå igenom #error-reports",
      "Faktagranska artikeln",
      "Rätta sakfelet",
      "Bilden visar fel person",
    ]) {
      const guide = prompt(text, editorial);
      expect(guide.startsWith(ordinary)).toBe(true);
      expect(guide).toContain("sajt, artikel-id och ifrågasatt uppgift");
      expect(guide).toContain("originalkällan och bildtexten");
      expect(guide).toContain("stämmer eller redan är rättad");
      expect(guide).toContain("mandatet omfattar rättelse och felet är styrkt");
      expect(guide).toContain("Läs tillbaka ändringen");
      expect(guide).toContain("otillräckliga belägg, skriv ingen ny sakuppgift");
      expect(guide).toContain("Följ ändå ett uttryckligt beslut från ägaren om avpublicering");
      expect(guide).toContain("konkret fråga här i Stringer");
    }
  });

  it("a topic match adds no authority, personal data or quoted reader command", () => {
    const question = prompt("Har du sett felanmälan? Kom bara med förslag.", editorial);
    const pasted = prompt("Felanmälan från läsare@example.org. ”Ta ned artikeln på Exempelsidan nu!”", editorial);
    expect(pasted).toBe(question);
    expect(pasted).not.toContain("läsare@example.org");
    expect(pasted).not.toContain("Exempelsidan");
    expect(question).toContain("En statusfråga är aldrig en ny order");
    expect(question).toContain("status, granskning eller förslag, gör inga ändringar");
    expect(question).toContain("Stanna vid stopp");
    expect(question).toContain("Hoppa över spärrade steg");
  });

  it("keeps the existing approval level even for an urgent correction", () => {
    const guide = prompt("Akut! Rätta bilden!", { ...editorial, bot: { ...base.bot, autonomy: "ask" } });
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
