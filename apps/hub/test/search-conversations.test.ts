import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { excerpt } from "../src/gateway/tools/conversations.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  t.script.reset();
});

/** A plain exchange in the bot's thread: the person writes, the bot answers. */
async function chat(c: Client, botId: string, text: string, answer: string) {
  t.script.push({ text: answer });
  await c.waitForRun((await c.send(botId, text)).runId!);
}

/** Runs one search_conversations call and returns what the model got back. */
async function search(c: Client, botId: string, args: Record<string, unknown>) {
  t.script.push({ toolCalls: [{ name: "search_conversations", args }] }, { text: "Klart." });
  const { runId } = await c.send(botId, "Vad sa vi om det?");
  const run = await c.waitForRun(runId!);
  const result = [...t.script.requests.at(-1)!].reverse().find((m) => m.role === "tool")?.content ?? "";
  return { run, result: result as string };
}

describe("search_conversations", () => {
  it("finds the owner's and the bot's own earlier words, with date and who said it, best hit first", async () => {
    const bot = await martin.createBot(t);
    await chat(martin, bot.id, "Vi ska bevaka kommunfullmäktige i Ängelholm på måndagar.", "Noterat, jag bevakar fullmäktige.");
    await chat(martin, bot.id, "Glöm inte bageriet Solrosen på Storgatan.", "Solrosen är tillagt.");
    const { run, result } = await search(martin, bot.id, { query: "fullmäktige Ängelholm" });
    expect(run.status).toBe("completed");
    expect(result).toContain('Tidigare samtal om "fullmäktige Ängelholm"');
    expect(result).toMatch(/1\. \d{4}-\d{2}-\d{2} \d{2}:\d{2}, Ägaren:\n {3}Vi ska bevaka kommunfullmäktige i Ängelholm/);
    expect(result).not.toContain("Solrosen");
  });

  it("finds names the stemmer does not know through the substring fallback", async () => {
    const bot = await martin.createBot(t);
    await chat(martin, bot.id, "Org.nr för Saxen är 556677-8899.", "Uppfattat.");
    const { result } = await search(martin, bot.id, { query: "556677-8899" });
    expect(result).toContain("556677-8899");
  });

  it("never sees another bot's thread or another person's conversations", async () => {
    const mine = await martin.createBot(t);
    const other = await martin.createBot(t);
    const fredriks = await fredrik.createBot(t);
    await chat(martin, other.id, "Hemligt projekt Blåsippan.", "Okej.");
    await chat(fredrik, fredriks.id, "Blåsippan är Fredriks sak.", "Okej.");
    const { result } = await search(martin, mine.id, { query: "Blåsippan" });
    expect(result).toContain('Inga tidigare samtal med "Blåsippan".');
  });

  it("leaves out the current run's own message", async () => {
    const bot = await martin.createBot(t);
    t.script.push({ toolCalls: [{ name: "search_conversations", args: { query: "Vitsippan" } }] }, { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "Vad sa vi om Vitsippan?")).runId!);
    const result = [...t.script.requests.at(-1)!].reverse().find((m) => m.role === "tool")?.content ?? "";
    expect(result).toContain('Inga tidigare samtal med "Vitsippan".');
  });
});

describe("search_conversations: excerpt", () => {
  it("keeps short texts whole and cuts long ones around the hit", () => {
    expect(excerpt("Kort  text\nhär", ["text"])).toBe("Kort text här");
    const long = `${"början ".repeat(60)}MITTEN är här ${"slut ".repeat(60)}`;
    const cut = excerpt(long, ["mitten"]);
    expect(cut.startsWith("…")).toBe(true);
    expect(cut.endsWith(" …")).toBe(true);
    expect(cut).toContain("MITTEN är här");
    expect(cut.length).toBeLessThan(300);
  });
});
