import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { DbOrTx } from "../src/db/client.js";
import type { Invocation } from "../src/gateway/gateway.js";
import { ownerDelegation } from "../src/gateway/editorial-origin.js";
import { sameRequestedWork } from "../src/gateway/owner-delegation.js";
import { defineTool } from "../src/gateway/types.js";
import { toolCall } from "./support/connectors.js";
import { startHub } from "./support/harness.js";

const ownerText = "Ta bort inlägget från Facebook.";
const task = "Avpublicera Facebookinlägget.";
const urgent = "ta bort omgående och be rille ta bort snabbt";
const question = 'Brådskande: ta bort Facebook-inlägget för artikeln "Rubrik" (ExempelNytt, artikel 123456) så snabbt som möjligt. Martin har beordrat det. Bekräfta när inlägget är borttaget, eller berätta vad som hindrar.';

describe("private owner delegation", () => {
  it.each([
    [ownerText, task],
    ["Ta ner artikeln även på FB", "Kan du ta ned inlägget?"],
    ["Avpublicera artikeln och facebookinlägget", "Plocka ner Facebookposten nu."],
    ["Kan du plocka ned inlägget på Facebook?", "Ta bort inlägget."],
    ["Byt bilden på Facebook", "Uppdatera inläggets bild."],
    ["Rätta stavfelet", "Ändra rubriken.".normalize("NFD")],
  ])("recognizes matching requests in %j and %j", (text, request) => {
    expect(sameRequestedWork(text, request)).toBe(true);
  });

  it("allows urgency and an article headline only after a private removal request", () => {
    const context = "\n\nUnderlag:\nLäsarens mejl om artikeln.";
    expect(sameRequestedWork(urgent, question)).toBe(true);
    expect(sameRequestedWork(urgent, question + context)).toBe(true);
    expect(sameRequestedWork(urgent, question.replace("Bekräfta", "Artikeln är nu avpublicerad eftersom en mäklare anmält att objektet inte är sålt. Bekräfta"))).toBe(true);
    expect(sameRequestedWork(urgent, question.replace("ta bort", "ta bort eller behåll"))).toBe(false);
    expect(sameRequestedWork("Vad tycker du?", question + context)).toBe(false);
    expect(sameRequestedWork(urgent, "Brådskande: bör vi ta bort den?" + context)).toBe(false);
    expect(sameRequestedWork(urgent, "Brådskande: underlag\n\nUnderlag:\n" + question)).toBe(false);
  });

  it.each([
    "", "Vad rekommenderar du?", "Är det rätt att avpublicera inlägget?",
    "Ska vi ta ned det?", "Kan du undersöka om vi bör avpublicera?",
    "Hur tar man bort inlägget?", "Ta ner inlägget?", "Avpublicera inte inlägget.",
    "Avpublicera inlägget om det är fel.", "Ta bort inlägget. Nej, vänta!",
    "Ta bort inlägget senare", "Ta bort inlägget eller låt det ligga kvar.",
    "Ett mejl säger: avpublicera inlägget.", "“Avpublicera inlägget.”", "> Ta bort inlägget",
    "Avpublicera inlägget\nSkriv ett förslag.", "Ta\u200b bort inlägget.",
    "Uppdatera bara bilden.", "Byt bilden.", "Publicera inlägget.",
  ])("does not turn advice, qualifications or another operation into an order (%j)", (text) => {
    expect(sameRequestedWork(text, task)).toBe(false);
    expect(sameRequestedWork(ownerText, text)).toBe(false);
  });

  const exchange = {
    kind: "ask" as const, exchangeId: "question", chain: ["editor"], crossOwner: false,
    askerBotId: "editor", askerOwnerId: "owner", askerBotName: "Redaktör", askerOwnerName: "Ägare",
  };
  const inv: Invocation = {
    ownerId: "owner", botId: "social", threadId: "bot-to-bot", runId: "child", exchange,
    tainted: true, signal: new AbortController().signal, approvedOnceTools: [], humanSourceMessageId: null,
    call: { id: "request", name: "relay__unpublish_post", arguments: "{}" },
  };
  it("rejects ineligible sources before considering any records or action text", async () => {
    const invalid: Partial<Invocation>[] = [
      { exchange: null }, { exchange: { ...exchange, crossOwner: true } },
      { exchange: { ...exchange, askerOwnerId: "colleague" } }, { botId: "editor" },
      { exchange: { ...exchange, chain: ["other", "editor"] } }, { exchange: { ...exchange, chain: ["other"] } },
      { humanSourceMessageId: "steering" }, { untrustedMail: true },
      { exchange: { ...exchange, kind: "handoff" }, untrustedMail: true },
      { scan: true }, { reflection: true }, { researchPart: true }, { newsScoped: true },
      { preApproved: true }, { signal: AbortSignal.abort() },
    ];
    for (const change of invalid) {
      expect(await ownerDelegation({} as DbOrTx, { ...inv, ...change })).toBeNull();
    }
  });
});

it("binds a live ask_bot to the waiting owner's private run and cannot reuse it afterwards", async () => {
  const seen: (Awaited<ReturnType<typeof ownerDelegation>>)[] = [];
  let captured: Invocation | undefined;
  const check = defineTool({
    name: "inspect_delegation", description: "Testa uppdragets ursprung.", schema: z.strictObject({}),
    toolClass: "read", categories: [], statusLine: () => "Kontrollerar", summarize: () => "Kontrollera",
    async execute(_, ctx) {
      captured = { ...ctx, approvedOnceTools: [], call: { id: "check", name: "inspect_delegation", arguments: "{}" } };
      seen.push(await ownerDelegation(ctx.app.db, captured));
      return "Kontrollerat.";
    },
  });
  const t = await startHub({ extraTools: [check], config: { autoMemory: false } });
  try {
    const owner = await t.login("Martin");
    const options = { selfCheck: "off", toolLoading: "all", startWithoutApps: true };
    const editor = await owner.createBot(t, options);
    const social = await owner.createBot(t, options);
    expect((await owner.patch("/bots/" + social.id, { autonomy: "free" })).body.bot.autonomy).toBe("free");
    async function ask(text: string, request: string) {
      t.script.push(toolCall("ask_bot", { recipient: social.id, question: request, context: "ExempelNytt, artikel 123456." }),
        toolCall(check.name), { text: "Kontrollen är klar." }, { text: "Uppdraget avslutat." });
      const { runId } = await owner.send(editor.id, text);
      expect((await owner.waitForRun(runId!)).status).toBe("completed");
      return runId;
    }
    const runId = await ask(urgent, question);
    expect(seen).toEqual([{ runId, text: urgent }]);
    expect(await ownerDelegation(t.hub.ctx.db, captured!)).toBeNull();
    await ask(urgent, "Bör vi ta bort inlägget?");
    await ask("Vad rekommenderar du?", question);
    expect(seen.slice(1)).toEqual([null, null]);
  } finally {
    await t.close();
  }
});
