import { ApprovalSchema, BotToolSchema, BotToolsResponseSchema, limitText, type ToolLimit } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { brokenLimit, parseLimitNumber } from "../src/gateway/limits.js";
import { addConnector, enable, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * "Tillåt inom gränser" (rule allow_within): within the limits the call runs without a card and is logged;
 * outside them the rule's card says which limit was broken. Never on delete/pay/sign, G-06, an always-asking
 * tool or an app tool no admin has reviewed.
 */

let t: TestHub;
let martin: Client; // admin
let fredrik: Client;
let fake: FakeMcpServer;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  fake = await startFakeMcp({
    extraTools: [
      { name: "skicka_offert", description: "Skickar en offert till en kund.", params: ["kund", "rabatt", "orsak", "text"], readOnly: false, openWorld: true },
    ],
  });
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});
beforeEach(() => t.script.reset());

async function setup() {
  const connector = await addConnector(martin, fake);
  const bot = await martin.createBot(t);
  await enable(martin, bot.id, connector.id, "read_write");
  return { connector, bot, tool: (name: string) => `${connector.slug}__${name}` };
}

async function acceptAll(connectorId: string) {
  expect((await martin.post(`/admin/connectors/${connectorId}/tools/accept`, {})).status).toBe(200);
}

async function setLimits(botId: string, tool: string, limits: unknown[]) {
  return martin.put(`/bots/${botId}/tools/${tool}`, { rule: "allow_within", limits });
}

async function pending(botId: string) {
  return ((await martin.get(`/approvals?status=pending&botId=${botId}`)).body.approvals as unknown[]).map((a) => ApprovalSchema.parse(a));
}

/** Runs one tool call: true when it ran straight through, false when it parked on a card. */
async function runs(botId: string, name: string, args: Record<string, unknown> = {}): Promise<boolean> {
  t.script.push(toolCall(name, args), { text: "Klart." });
  const { runId } = await martin.send(botId, `Kör ${name}`);
  const run = await martin.waitForRun(runId!, ["completed", "failed", "stopped", "waiting_approval"]);
  return run.status === "completed";
}

const calls = (name: string) => fake.calls.filter((c) => c.tool === name);

describe("limit checks", () => {
  it("reads numbers in text, and nothing else", () => {
    expect(parseLimitNumber(10)).toBe(10);
    expect(parseLimitNumber("4 500 kr")).toBe(4500);
    expect(parseLimitNumber("4 500 SEK")).toBe(4500);
    expect(parseLimitNumber("10%")).toBe(10);
    expect(parseLimitNumber("1,5")).toBe(1.5);
    expect(parseLimitNumber("499:-")).toBe(499);
    expect(parseLimitNumber("ungefär tio")).toBeNull();
    expect(parseLimitNumber("15 tusen")).toBeNull();
    expect(parseLimitNumber("")).toBeNull();
    expect(parseLimitNumber(true)).toBeNull();
  });

  it("explains each broken limit, and nested fields work", () => {
    const max: ToolLimit = { arg: "rabatt", op: "max", value: 10 };
    expect(brokenLimit(max, { rabatt: "10 %" })).toBeNull();
    expect(brokenLimit(max, { rabatt: 15 })).toBe("rabatt 15 är mer än 10");
    expect(brokenLimit(max, {})).toBe("rabatt saknas i anropet");
    expect(brokenLimit(max, { rabatt: "mycket" })).toContain("går inte att läsa som ett tal");
    expect(brokenLimit({ arg: "belopp", op: "min", value: 100 }, { belopp: "50 kr" })).toBe("belopp 50 är mindre än 100");
    expect(brokenLimit({ arg: "kund.land", op: "one_of", values: ["SE", "NO"] }, { kund: { land: "se" } })).toBeNull();
    expect(brokenLimit({ arg: "kund.land", op: "one_of", values: ["SE", "NO"] }, { kund: { land: "DK" } })).toBe('kund.land "DK" är inte en av SE, NO');
    expect(brokenLimit({ arg: "text", op: "not_contains", values: ["gratis"] }, { text: "Helt GRATIS!" })).toBe('text innehåller "gratis"');
    const domain: ToolLimit = { arg: "to", op: "ends_with", values: ["@notisen.se"] };
    expect(brokenLimit(domain, { to: ["a@notisen.se", "Bo <b@notisen.se>"] })).toBeNull();
    expect(brokenLimit(domain, { to: "a@notisen.se; c@gmail.com" })).toBe('to "c@gmail.com" slutar inte på @notisen.se');
    expect(brokenLimit(domain, { to: " , " })).toBe("to saknas i anropet");
    expect(limitText(max)).toBe("rabatt ≤ 10");
    expect(limitText(domain)).toBe("to slutar på @notisen.se");
  });
});

describe("Tillåt inom gränser", () => {
  it("runs within the limit without a card and logs it; outside it asks with the broken limit", async () => {
    const { connector, bot, tool } = await setup();
    await acceptAll(connector.id);
    const offert = tool("skicka_offert");
    const set = await setLimits(bot.id, offert, [{ arg: "rabatt", op: "max", value: 10 }]);
    expect(set.status).toBe(200);
    expect(BotToolSchema.parse(set.body.tool)).toMatchObject({
      rule: "allow_within",
      isDefaultRule: false,
      limits: [{ arg: "rabatt", op: "max", value: 10 }],
    });
    expect(set.body.tool.allowedRules).toContain("allow_within");

    // Within: no card, the call reaches the app, the log says it ran under the limit.
    expect(await runs(bot.id, offert, { kund: "Acme", rabatt: "10%" })).toBe(true);
    expect(calls("skicka_offert").at(-1)!.args).toEqual({ kund: "Acme", rabatt: "10%" });
    expect(await pending(bot.id)).toHaveLength(0);
    const events = (await martin.get("/admin/events?types=tool.within_limits&limit=200")).body.events as {
      botId: string;
      payload: Record<string, unknown>;
    }[];
    expect(events.filter((e) => e.botId === bot.id)).toHaveLength(1);
    expect(events.find((e) => e.botId === bot.id)!.payload).toMatchObject({ tool: offert, limits: "rabatt ≤ 10" });

    // Outside: the rule's card, the broken limit first; nothing sent.
    const sent = calls("skicka_offert").length;
    expect(await runs(bot.id, offert, { kund: "Acme", rabatt: "15 %" })).toBe(false);
    const [card] = await pending(bot.id);
    expect(card!.reason).toBe("rule");
    expect(card!.summary.split("\n")[0]).toBe("Utanför gränsen: rabatt 15 är mer än 10.");
    expect(calls("skicka_offert").length).toBe(sent);

    // "Tillåt alltid" on a card outside the limits counts as once: the call runs, the limits stay.
    const decided = await martin.post(`/approvals/${card!.id}/decision`, { decision: "allow_always" });
    expect(decided.status).toBe(200);
    expect(decided.body.approval.resolutionNote).toContain("utanför gränserna");
    const list = BotToolsResponseSchema.parse((await martin.get(`/bots/${bot.id}/tools`)).body);
    const after = list.connectors.flatMap((g) => g.tools).find((x) => x.name === offert)!;
    expect(after).toMatchObject({ rule: "allow_within", limits: [{ arg: "rabatt", op: "max", value: 10 }] });
    // The next call outside the limits asks again.
    expect(await runs(bot.id, offert, { kund: "Acme", rabatt: "20" })).toBe(false);
  });

  it("a missing argument or a number that cannot be read asks", async () => {
    const { connector, bot, tool } = await setup();
    await acceptAll(connector.id);
    const offert = tool("skicka_offert");
    expect((await setLimits(bot.id, offert, [{ arg: "rabatt", op: "max", value: 10 }])).status).toBe(200);

    expect(await runs(bot.id, offert, { kund: "Acme" })).toBe(false);
    let [card] = await pending(bot.id);
    expect(card!.summary).toContain("Utanför gränsen: rabatt saknas i anropet");
    await martin.post(`/approvals/${card!.id}/decision`, { decision: "deny" });

    expect(await runs(bot.id, offert, { kund: "Acme", rabatt: "ungefär tio" })).toBe(false);
    [card] = await pending(bot.id);
    expect(card!.summary).toContain('rabatt "ungefär tio" går inte att läsa som ett tal');
  });

  it('"slutar på" checks every address; one wrong one asks', async () => {
    const { connector, bot, tool } = await setup();
    await acceptAll(connector.id);
    const send = tool("send_message");
    expect((await setLimits(bot.id, send, [{ arg: "to", op: "ends_with", values: ["@notisen.se"] }])).status).toBe(200);

    expect(await runs(bot.id, send, { to: "anna@notisen.se, bo@notisen.se", text: "Hej" })).toBe(true);
    expect(await runs(bot.id, send, { to: "anna@notisen.se, bo@gmail.com", text: "Hej" })).toBe(false);
    const [card] = await pending(bot.id);
    expect(card!.summary).toContain('Utanför gränsen: to "bo@gmail.com" slutar inte på @notisen.se');
    expect(calls("send_message").filter((c) => (c.args as { to: string }).to.includes("gmail"))).toHaveLength(0);
  });

  it("text limits: one of, does not contain – every limit must hold", async () => {
    const { connector, bot, tool } = await setup();
    await acceptAll(connector.id);
    const offert = tool("skicka_offert");
    const res = await setLimits(bot.id, offert, [
      { arg: "orsak", op: "one_of", values: ["spam", "reklam"] },
      { arg: "text", op: "not_contains", values: ["gratis"] },
    ]);
    expect(res.status).toBe(200);
    expect(await runs(bot.id, offert, { orsak: "Spam", text: "Offert" })).toBe(true);
    expect(await runs(bot.id, offert, { orsak: "hat", text: "Gratis offert" })).toBe(false);
    const [card] = await pending(bot.id);
    expect(card!.summary.split("\n")[0]).toBe('Utanför gränsen: orsak "hat" är inte en av spam, reklam; text innehåller "gratis".');
  });

  it("works on a built-in tool (send_email)", async () => {
    const bot = await martin.createBot(t);
    expect((await setLimits(bot.id, "send_email", [{ arg: "to", op: "ends_with", values: ["@notisen.se"] }])).status).toBe(200);
    const email = (to: string) => ({ toolCalls: [{ name: "send_email", args: { to, subject: "Hej", body: "Hej!" } }] });
    t.script.push(email("anna@notisen.se"), { text: "Skickat." });
    expect((await martin.waitForRun((await martin.send(bot.id, "Mejla Anna")).runId!)).status).toBe("completed");
    t.script.push(email("anna@example.com"), { text: "Skickat." });
    const { runId } = await martin.send(bot.id, "Mejla Anna igen");
    expect((await martin.waitForRun(runId!, ["completed", "waiting_approval"])).status).toBe("waiting_approval");
  });
});

describe("where allow_within may be stored", () => {
  it("never on delete, pay/book, sign, G-06, an always-asking tool or an unreviewed app tool", async () => {
    const { connector, bot, tool } = await setup();
    const limit = [{ arg: "id", op: "max", value: 1 }];

    // Unreviewed app tool: refused, and not offered.
    const unreviewed = await setLimits(bot.id, tool("send_message"), [{ arg: "to", op: "ends_with", values: ["@notisen.se"] }]);
    expect(unreviewed.status).toBe(400);
    expect(unreviewed.body.error.message).toContain("Tillåt inom gränser");
    const before = BotToolsResponseSchema.parse((await martin.get(`/bots/${bot.id}/tools`)).body);
    expect(before.connectors.flatMap((g) => g.tools).find((x) => x.name === tool("send_message"))!.allowedRules).not.toContain("allow_within");

    await acceptAll(connector.id);
    // delete_item is send_external + delete.
    expect((await setLimits(bot.id, tool("delete_item"), limit)).status).toBe(400);
    await review(martin, connector.id, "create_draft", { toolClass: "write", categories: ["pay_or_book"] });
    expect((await setLimits(bot.id, tool("create_draft"), [{ arg: "subject", op: "max", value: 1 }])).status).toBe(400);
    await review(martin, connector.id, "send_message", { toolClass: "write", categories: ["sign"] });
    expect((await setLimits(bot.id, tool("send_message"), [{ arg: "to", op: "max", value: 1 }])).status).toBe(400);
    await review(martin, connector.id, "transfer_funds", { toolClass: "write", categories: ["move_money"] });
    expect((await setLimits(bot.id, tool("transfer_funds"), [{ arg: "amount", op: "max", value: 1 }])).status).toBe(400);

    // Built-ins: delete_file (delete), propose_routine (always asks), a read tool.
    expect((await setLimits(bot.id, "delete_file", [{ arg: "path", op: "one_of", values: ["a.txt"] }])).status).toBe(400);
    expect((await setLimits(bot.id, "propose_routine", [{ arg: "title", op: "one_of", values: ["x"] }])).status).toBe(400);
    expect((await setLimits(bot.id, "get_current_time", [{ arg: "x", op: "max", value: 1 }])).status).toBe(400);
    const list = BotToolsResponseSchema.parse((await martin.get(`/bots/${bot.id}/tools`)).body);
    const byName = Object.fromEntries(list.tools.map((x) => [x.name, x]));
    expect(byName.send_email!.allowedRules).toContain("allow_within");
    expect(byName.delete_file!.allowedRules).not.toContain("allow_within");
    expect(byName.propose_routine!.allowedRules).not.toContain("allow_within");
  });

  it("a stored allow_within stops counting when the tool no longer qualifies (re-marked as delete)", async () => {
    const { connector, bot, tool } = await setup();
    await acceptAll(connector.id);
    const offert = tool("skicka_offert");
    expect((await setLimits(bot.id, offert, [{ arg: "rabatt", op: "max", value: 10 }])).status).toBe(200);
    await review(martin, connector.id, "skicka_offert", { toolClass: "write", categories: ["send_external", "delete"] });
    const list = BotToolsResponseSchema.parse((await martin.get(`/bots/${bot.id}/tools`)).body);
    expect(list.connectors.flatMap((g) => g.tools).find((x) => x.name === offert)).toMatchObject({ rule: "ask", isDefaultRule: true, limits: [] });
    expect(await runs(bot.id, offert, { rabatt: "5" })).toBe(false);
  });
});

describe("the API validates the limits", () => {
  it("needs limits with allow_within, at most five, known arguments, only the owner", async () => {
    const bot = await martin.createBot(t);
    const put = (body: unknown) => martin.put(`/bots/${bot.id}/tools/send_email`, body);
    const to = { arg: "to", op: "ends_with", values: ["@notisen.se"] };

    expect((await put({ rule: "allow_within" })).status).toBe(400);
    expect((await put({ rule: "allow_within", limits: [] })).status).toBe(400);
    expect((await put({ rule: "ask", limits: [to] })).status).toBe(400);
    expect((await put({ rule: "allow_within", limits: [{ arg: "to", op: "between", values: ["x"] }] })).status).toBe(400);
    expect((await put({ rule: "allow_within", limits: [{ arg: "to", op: "max", values: ["x"] }] })).status).toBe(400);
    expect((await put({ rule: "allow_within", limits: [{ arg: "to", op: "one_of", values: [] }] })).status).toBe(400);
    expect((await put({ rule: "allow_within", limits: Array.from({ length: 6 }, () => to) })).status).toBe(400);
    const unknown = await put({ rule: "allow_within", limits: [{ arg: "rabatt", op: "max", value: 10 }] });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.message).toContain("rabatt");
    expect((await fredrik.put(`/bots/${bot.id}/tools/send_email`, { rule: "allow_within", limits: [to] })).status).toBe(403);

    const ok = await put({ rule: "allow_within", limits: Array.from({ length: 5 }, () => to) });
    expect(ok.status).toBe(200);
    expect(ok.body.tool.limits).toHaveLength(5);
    // Another rule clears the limits; switching the tool off keeps them.
    expect((await put({ enabled: false })).body.tool).toMatchObject({ rule: "allow_within", enabled: false });
    expect((await put({ rule: "ask" })).body.tool).toMatchObject({ rule: "ask", limits: [] });
  });
});
