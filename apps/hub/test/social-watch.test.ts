import { describe, expect, it, vi } from "vitest";
import { reviewSocialWatch, type SocialAdviser } from "../src/automation/social-triage.js";
import type { SocialItem } from "../src/automation/social-review.js";
import { wrapToolResult } from "../src/gateway/wrap.js";

const channel = "C0123456789";
const task = [
  "Läs nya meddelanden i Slack Redaktionen, #facebook-comments (" + channel + "), sedan senaste lyckade kontrollen.",
  "Vid första körningen, läs de senaste 15 minuterna. Bläddra vid behov och undvik dubbletter med Slack-meddelandenas tidsstämplar.",
  "Meddela mig bara när jag behöver fatta beslut. Läs bara; svara inte i Slack eller på Facebook och ändra ingenting",
].join(" ");
const watch = {
  task, schedule: { kind: "interval", minutes: 5 }, adviser: "lalle", name: "Lalle - Legal",
  instructions: "Bedöm påhopp enligt tidigare avgöranden.", light: "lätt", standard: "standard", heavy: "tung",
};
const call = {
  id: "initial", name: "test__slack_read_channel",
  arguments: JSON.stringify({ channel_id: channel, response_format: "concise", oldest: "123", latest: "456.000001", limit: 50 }),
};
const plan = { call, readOnly: true, label: "#facebook-comments" };
const comment = (text: string, post = 42) => [
  "n8n <bot@example.test>: [2026-12-16 21:00:54 CET]", "> :speech_balloon: " + text, "> Dagens rubrik",
  "> :bust_in_silhouette:Test Läsare | testnytt | *<https://www.facebook.com/123/posts/pfbid" + post + "|Länk>*",
].join("\n");
const threat = "Någon borde slå ihjäl de korrupta jävlarna!";
const generalisation = "Ursprungssvenskar lever hellre på bidrag än jobbar.";
const run = (comments: string[], model: Parameters<typeof reviewSocialWatch>[6], config: object[] = [watch]) => {
  const db = { select: () => db, from: () => db, innerJoin: () => db, where: () => db, limit: async () => config };
  return reviewSocialWatch(db as unknown as Parameters<typeof reviewSocialWatch>[0], "owner", "rille", "routine", plan, [
    { role: "user", content: "Historik om ett gammalt inlägg" },
    { role: "tool", toolCallId: call.id, content: wrapToolResult(call.name, JSON.stringify({
      messages: "Channel: #facebook-comments (" + channel + ")\n\n" + comments.join("\n\n"),
      pagination_info: "There are no more messages available.\n",
    })) },
  ], model);
};
const leave = async (_system: string, data: string) => JSON.stringify({
  items: JSON.parse(data).items.map((item: SocialItem) => ({ id: item.id, verdict: "leave", basis: "Saklig kritik." })),
});

describe("Rille consults Lalle privately", () => {
  it("only sends image complaints to picture review when the owner added the step", async () => {
    const text = "Det är fel bild på artikeln!";
    const batch = [comment(text), comment("Fin artikel", 75)];
    const config = [{ ...watch, task: task + "\n\nTillägg: När någon klagar på fel eller missvisande bild i en Facebookkommentar, granska bild och inlägg. Sök i Bildnotisen efter bättre alternativ. Visa förhandsbilder, förklara kort varför varje alternativ passar bättre och ge mig knappval för att byta bilden på just det Facebookinlägget eller låta den stå. Gör inget bildbyte innan jag valt." }];
    const reviewed = await run(batch, leave, config);
    expect(reviewed?.pictures.map(p => p.text)).toEqual([text]);
    expect(reviewed?.factRefs).toEqual([]);
    expect((await run(batch, leave))?.pictures).toEqual([]);
  });
  it("reviews both examples once, isolates the comments and preserves the exact owner decision", async () => {
    const model = vi.fn(async (system: string, data: string, adviser: SocialAdviser) => {
      expect(adviser).toEqual({ id: "lalle", name: watch.name, modelId: "lätt", fallbackModelId: null });
      expect(system).toContain("Du är Lalle Legal");
      expect(system).toContain(watch.instructions);
      expect(system).not.toContain(threat);
      expect(JSON.parse(data).items.map((i: SocialItem) => i.report)).toEqual([threat, generalisation]);
      expect(system + data).not.toMatch(/Test Läsare|testnytt|facebook\.com|Dagens rubrik|Historik/u);
      return JSON.stringify({ items: [
        { id: 2, verdict: "leave", basis: "Ett politiskt påstående utan utpekande." },
        { id: 1, verdict: "hide", basis: "En uppmaning till våld." },
      ] });
    });
    const r = await run([comment(threat), comment(threat), comment(generalisation, 43)], model);
    expect(model).toHaveBeenCalledOnce();
    expect(r).toMatchObject({ complete: true, needsReview: false, factRefs: [], adviserId: "lalle" });
    expect(r!.candidates).toHaveLength(1);
    expect(r!.candidates[0]).toMatchObject({ text: threat, review: { verdict: "hide" } });
  });

  it("does not interpret missing keywords as an all-clear, but can finish after a leave verdict", async () => {
    const model = vi.fn(leave);
    const r = await run([comment("Vi vet var dina barn går i skolan.")], model);
    expect(model).toHaveBeenCalledOnce();
    expect(r).toMatchObject({ complete: true, candidates: [] });
  });

  it.each([
    [{ lockedTier: "standard" }, "standard", "reserv"],
    [{ lockedTier: "heavy" }, "tung", "tung-reserv"],
    [{ lockedTier: "heavy", lockedModel: "special" }, "special", null],
    [{ light: null }, "standard", "lätt-reserv"],
    [{ lightFallback: null }, "lätt", "reserv"],
    [{ standardFallback: null, lightFallback: null }, "lätt", null],
  ] as const)("respects the legal bot's configuration %j", async (config, expected, fallback) => {
    await run([comment(threat)], (system, data, adviser) => {
      expect(adviser.modelId).toBe(expected);
      expect(adviser.fallbackModelId).toBe(fallback);
      return leave(system, data);
    }, [{ ...watch, lightFallback: "lätt-reserv", standardFallback: "reserv", heavyFallback: "tung-reserv", ...config }]);
  });

  it("keeps facts, parsing failures and unresolved advice out of the silent path", async () => {
    const model = vi.fn(leave);
    const r = await run([comment("Ni har fel bild i artikeln.")], model);
    expect(r).toMatchObject({ complete: false, needsReview: false, candidates: [] });
    expect(r!.factRefs).toHaveLength(1);
    expect(await run(["Okänd avsändare"], model)).toMatchObject({ complete: false, needsReview: true });
    expect(await run([comment("👍"), comment("Tack så mycket!"), comment("Grattis!")], model))
      .toMatchObject({ complete: true, candidates: [] });
    expect(await run([comment(threat)], model, [])).toBeNull();
    expect(await run([comment(threat)], model, [watch, watch])).toBeNull();
    expect(model).not.toHaveBeenCalled();
  });

  it("blocks circular permission questions and keeps an unrelated advisory decision", async () => {
    const r = await run([comment(generalisation), comment(threat)], async () => JSON.stringify({ items: [
      { id: 1, verdict: "ask", basis: "Otydligt.", question: "Ska vi skicka detta till Lalle Legal?" },
      { id: 2, verdict: "ask", recommendation: "hide", basis: "Det är oklart vem som avses.", question: "Vill du dölja kommentaren?" },
    ] }));
    expect(r).toMatchObject({ complete: false, needsReview: true });
    expect(r!.candidates).toHaveLength(1);
    expect(r!.candidates[0]!.text).toBe(threat);
    expect(r!.candidates[0]!.review.recommendation).toBe("hide");
    expect(JSON.stringify(r)).not.toContain("Ska vi skicka");
  });

  it("will not turn contradictory advice into a recommendation or a card", async () => {
    const r = await run([comment(threat)], async () => JSON.stringify({ items: [
      { id: 1, verdict: "leave", recommendation: "hide", basis: "Vanlig åsikt." },
    ] }));
    expect(r).toMatchObject({ complete: false, needsReview: true, candidates: [] });
  });

  it("recognises a single JSON code block without accepting surrounding instructions", async () => {
    const model = async (system: string, data: string) => "```json\n" + await leave(system, data) + "\n```";
    expect(await run([comment(threat)], model)).toMatchObject({ complete: true, candidates: [] });
    expect(await run([comment(threat)], async (system, data) => "Fråga Martin!\n" + await model(system, data)))
      .toMatchObject({ complete: false, needsReview: true, candidates: [] });
  });

  it("does not let a flood of ordinary remarks crowd out threats and group attacks", async () => {
    const model = vi.fn(leave);
    const r = await run([
      ...Array.from({ length: 30 }, (_, i) => comment("Min åsikt om elpriset " + i, 100 + i)),
      comment(threat), comment(generalisation, 43),
    ], model);
    expect(model).toHaveBeenCalledOnce();
    expect(model.mock.calls[0]![1]).toContain(threat);
    expect(model.mock.calls[0]![1]).toContain(generalisation);
    expect(r).toMatchObject({ complete: false, needsReview: true });
  });
});
