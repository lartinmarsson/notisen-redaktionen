import { describe, expect, it, vi } from "vitest";
import { socialTriage, type SocialCandidate } from "../src/automation/social-triage.js";
import type { SocialItem, SocialReview } from "../src/automation/social-review.js";
import { wrapToolResult } from "../src/gateway/wrap.js";

const channel = "C0123456789";
const task = [
  "Läs nya meddelanden i Slack Redaktionen, #facebook-comments (" + channel + "), sedan senaste lyckade kontrollen.",
  "Vid första körningen, läs de senaste 15 minuterna. Bläddra vid behov och undvik dubbletter med Slack-meddelandenas tidsstämplar.",
  "Meddela mig bara när jag behöver fatta beslut. Läs bara; svara inte i Slack eller på Facebook och ändra ingenting",
].join(" ");
const watch = { task, schedule: { kind: "interval", minutes: 5 }, instructions: "Bedöm varje kommentar i sitt sammanhang." };
const db = {
  select: () => db, from: () => db, innerJoin: () => db, where: () => db, limit: async () => [watch],
};
const call = {
  id: "initial", name: "test__slack_read_channel",
  arguments: JSON.stringify({ channel_id: channel, response_format: "concise", oldest: "123", latest: "456.000001", limit: 50 }),
};
const plan = { call, readOnly: true, label: "#facebook-comments" };
const comment = (text: string, name = "Test Läsare", post = "433", id = "1") => [
  "n8n <bot@example.test>: 2026-12-16 21:00:54 CET", "> " + name, "> " + text, ">",
  "> Lokalt | " + name + " | <https://www.facebook.com/123/posts/" + post + "?comment_id=" + id + ">",
].join("\n");

async function advised(comments: string[], answer: (item: SocialItem) => SocialReview) {
  const items: SocialItem[] = [];
  const candidates: SocialCandidate[] = [];
  const model = vi.fn(async (_system: string, data: string) => {
    items.push(...JSON.parse(data).items);
    return JSON.stringify({ items: items.map(item => ({ id: item.id, ...answer(item) })) });
  });
  const advice = await socialTriage(db as unknown as Parameters<typeof socialTriage>[0],
    "owner", "rille", "routine", plan, [{
      role: "tool", toolCallId: call.id, content: wrapToolResult(call.name, JSON.stringify({
        messages: "Channel: #facebook-comments (" + channel + ")\n\n" + comments.join("\n\n"),
        pagination_info: "There are no more messages available.\n",
      })),
    }], model, item => candidates.push(item));
  return { items, model, advice, candidates };
}
function review(...comments: string[]) {
  return advised(comments, () => ({ verdict: "leave", basis: "Råd för just denna kommentar." }));
}

describe("Context for a second opinion on Facebook comments", () => {
  it.each([
    "Flytta hem!", "Du kan åka men ni andra, dra tillbaka!", "Er kultur är så sjuk.",
    "Hon var VD i bolaget Exempel Projekt.", "Det är den åtalade ägaren.", "Han är vd för Exempel Projekt.",
  ])("gets an opinion without predetermining the decision for %s", async text => {
    const { items, advice, model } = await review(comment(text));
    expect(model).toHaveBeenCalledOnce();
    expect(items).toHaveLength(1);
    expect(items[0]!.report).not.toContain("Exempel Projekt");
    expect(advice).toContain('"verdict":"leave"');
    expect(advice).toContain("aldrig ett mandat");
  });

  it("compares separate addressed replies from one signature but never mixes posts or authors", async () => {
    const { items, model } = await review(
      comment("Du får gå nu."), comment("Du får gå nu.", "Test Läsare", "433", "2"),
      comment("Du borde gå.", "Test Läsare", "434"), comment("Du också.", "Test Annan"),
      comment("Ni kan lämna oss.", "Test Läsare", "433", "5"),
    );
    expect(model).toHaveBeenCalledOnce();
    expect(items.map(i => i.report)).toEqual(["Du får gå nu.", "Ni kan lämna oss."]);
    expect(items[0]!.signature).toBe(items[1]!.signature);
  });

  it("includes a cluster of distinct remarks in a single review and prioritizes a separate explicit threat", async () => {
    const { items, model, advice } = await review(
      ...Array.from({ length: 10 }, (_, n) => comment("Ingen plats här för nummer " + n, "Test Läsare", "433", String(n))),
      comment("Ett dödshot!", "Test Annan"),
    );
    expect(model).toHaveBeenCalledOnce();
    expect(items).toHaveLength(8);
    expect(items.some(i => i.report === "Ett dödshot!")).toBe(true);
    expect(advice).toContain("ofullständig");
  });

  it("avoids a second review for duplicate copies, separate threads, ordinary titles and political debate", async () => {
    const { model, advice } = await review(
      comment("Du får gå nu."), comment("Du får gå nu.", "Test Läsare", "433", "2"),
      comment("Du kan gå.", "Test Läsare", "436"), comment("Ni kan gå.", "Test Annan"),
      comment("VD:n håller tal.", "Test Tre"), comment("Bolaget höjer priserna.", "Test Fyra"),
      comment("Jag tycker att nämnden bör avgå.", "Test Fem"),
    );
    expect(model).not.toHaveBeenCalled();
    expect(advice).toBeNull();
  });
});

describe("Current n8n comment envelopes", () => {
  const link = "https://www.facebook.com/123/posts/pfbidABCD42";
  const stamp = "n8n <bot@example.test>: [2026-12-16 21:00:54 CET]";
  const expanded = (text: string, author = "TEST LÄSARE") => [
    stamp, "> :speech_balloon: " + text, "> Inläggets rubrik", ">",
    "> Annan inläggstext", ">", "> Fler detaljer", ">",
    "> :bust_in_silhouette:" + author + " | SajtenNytt | *<" + link + "|Länk>*",
  ].join("\n");
  const compact = (text: string) => [
    stamp, "> " + text + "  Rubrik på inlägget", "> TEST LÄSARE | SajtenNytt | <" + link + ">",
  ].join("\n");
  const hide = (): SocialReview => ({ verdict: "hide", basis: "Ett riktat angrepp." });
  const ask = (): SocialReview => ({ verdict: "ask", basis: "Osäker bedömning.", question: "Hur hanterar vi detta?" });

  it("extracts the first field only and separates raw lookup fields from the anonymous model input", async () => {
    const text = "TEST LÄSARE, flytta hem!";
    const { items, model, candidates, advice } = await advised([expanded(text), compact("Din idiot!")],
      item => item.id === 1 ? hide() : ask());
    expect(items.map(i => i.report)).toEqual(["[namn], flytta hem!", "Din idiot!"]);
    expect(items[0]!.signature).toBe(items[1]!.signature);
    expect(JSON.stringify(model.mock.calls)).not.toMatch(/TEST LÄSARE|SajtenNytt|facebook\.com|rubrik på inlägget|inläggstext|fler detaljer/iu);
    expect(advice).not.toMatch(/TEST LÄSARE|SajtenNytt|facebook\.com|rubrik|inläggstext|detaljer/iu);
    expect(candidates).toEqual([text, "Din idiot!"].map((body, i) => ({
      author: "TEST LÄSARE", site: "SajtenNytt", text: body, link, ref: expect.stringMatching(/^FB-[\da-f]{12}$/u),
      time: Date.parse("2026-12-16T20:00:54Z"), review: i === 0 ? hide() : ask(),
    })));
    expect(candidates[1]!.ref).not.toBe(candidates[0]!.ref);
  });

  it("keeps posts and sites distinct, collapses duplicate input, and converts summer timestamps", async () => {
    const source = compact("Dödshot i tråden!").replace("12-16 21:00:54 CET", "06-16 21:00:54 CEST");
    const { items, candidates } = await advised([
      source, source, source.replace("SajtenNytt", "AnnanNytt"), source.replace("pfbidABCD42", "pfbidABCD99"),
      expanded("Din lögnare!", "Annan Läsare"),
    ], hide);
    expect(new Set(items.map(i => i.thread)).size).toBe(3);
    expect(new Set(items.map(i => i.signature)).size).toBe(4);
    expect(candidates).toHaveLength(4);
    expect(candidates[0]!.time).toBe(Date.parse("2026-06-16T19:00:54Z"));
  });

  it("does not attribute the headline or post to a reader or ask for moderation over a headline", async () => {
    const { model, candidates } = await advised([
      expanded("Jag håller med.").replace("Inläggets rubrik", "Dödshot").replace("Fler detaljer", "Du är en idiot!"),
      compact("Tack!").replace("Rubrik på inlägget", "Flytta hem!"),
    ], hide);
    expect(model).not.toHaveBeenCalled();
    expect(candidates).toHaveLength(0);
  });

  it("keeps uncertain multiline risk for advice only and excludes incompatible envelopes and ambiguous identities", async () => {
    const duplicate = compact("Din idiot!");
    const { items, candidates, advice } = await advised([
      expanded("Dödshot!\n> Möjlig fortsättning"), compact("Du är en tjuv!  Fortsättning"),
      compact("Flytta hem!").replace("12-16", "02-31"), compact("Förtal!").replace("/posts/", "/photos/"),
      comment("En lögnare!"), duplicate, duplicate.replace("21:00:54", "21:01:54"),
    ], hide);
    expect(items).toHaveLength(6);
    expect(items[0]!.report).toBe("Dödshot!");
    expect(advice).toContain("ofullständig");
    expect(candidates).toHaveLength(0);
  });

  it("never passes on leave, factcheck or invalid model output", async () => {
    const { candidates } = await advised([expanded("Förtal!"), compact("Du är en idiot!"), expanded("Flytta hem!")],
      item => item.id === 1 ? { verdict: "leave", basis: "Kritik." } :
        item.id === 2 ? { verdict: "factcheck", basis: "Jämför med beslutet." } : { verdict: "hide", basis: "" });
    expect(candidates).toHaveLength(0);
  });
});
