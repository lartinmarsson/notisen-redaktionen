import type { Approval, Bot } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * create_bot and update_bot: the main bot sets up its owner's bots when asked. Every call is a card the owner
 * answers; nothing changes before the yes (L-08).
 */
let t: TestHub;
let martin: Client;
let fredrik: Client;
let fake: FakeMcpServer;
let chief: Bot;
let previousPrimary: Bot | undefined;
let connectorId: string;
let connectorName: string;
const stamp = Date.now().toString(36);

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;
const botsOf = async (c: Client) => (await c.get("/bots")).body.bots as Bot[];
const byName = async (name: string) => (await botsOf(martin)).find((b) => b.name === name);
const pending = async (botId: string) => (await martin.get(`/approvals?status=pending&botId=${botId}`)).body.approvals as Approval[];
const accessOf = async (botId: string) =>
  ((await martin.get(`/bots/${botId}/connectors`)).body.connectors as { connector: { id: string }; access: string }[]).find(
    (x) => x.connector.id === connectorId,
  )!.access;

/** The main bot calls the tool; the run parks on the card. */
async function ask(name: string, args: Record<string, unknown>, after = "Klart.") {
  t.script.push(toolCall(name, args), { text: after });
  const runId = (await martin.send(chief.id, "Gör det")).runId!;
  await martin.waitForRun(runId, ["waiting_approval"]);
  const [card] = await pending(chief.id);
  return { runId, card: card! };
}

async function decide(runId: string, card: Approval, decision: "allow_once" | "allow_always" | "deny") {
  expect((await martin.post(`/approvals/${card.id}/decision`, { decision })).status).toBe(200);
  await martin.waitForRun(runId);
}

beforeAll(async () => {
  t = await startHub();
  fake = await startFakeMcp();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  previousPrimary = (await botsOf(martin)).find((b) => b.isPrimary);
  chief = await martin.createBot(t, { name: `Chefen ${stamp}`, isPrimary: true, selfCheck: "off" });
  const connector = await addConnector(martin, fake);
  connectorId = connector.id;
  connectorName = connector.name;
});
afterAll(async () => {
  // The main bot is one per person and shared by every test file: give it back.
  if (previousPrimary) await martin.patch(`/bots/${previousPrimary.id}`, { isPrimary: true });
  else await martin.patch(`/bots/${chief.id}`, { isPrimary: false });
  await martin.del(`/admin/connectors/${connectorId}`);
  await fake.stop();
  await t.close();
});
beforeEach(() => t.script.reset());

describe("the main bot sets up its owner's bots", () => {
  it("only the main bot has the tools, and its prompt says how", async () => {
    const helper = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(toolCall("update_bot", { bot: helper.name, browser: true }), { text: "Ok." });
    const r = await martin.send(helper.id, "Slå på webbläsaren");
    await martin.waitForRun(r.runId!);
    expect(t.script.offered[0]).not.toContain("update_bot");
    expect(t.script.offered[0]).not.toContain("create_bot");
    expect((await martin.get(`/runs/${r.runId}`)).body.toolCalls[0]).toMatchObject({ tool: "update_bot", outcome: "refused", errorCode: "primary_only" });
    expect(((await martin.get(`/bots/${helper.id}`)).body.bot as Bot).browserEnabled).toBe(false);

    t.script.reset();
    t.script.push({ text: "Hej." });
    const r2 = await martin.send(chief.id, "Hej");
    await martin.waitForRun(r2.runId!);
    expect(t.script.offered[0]).toContain("update_bot");
    expect(t.script.offered[0]).toContain("create_bot");
    const system = t.script.requests[0]![0]!.content as string;
    expect(system).toContain("update_bot");
    expect(system).toContain("säger ja");
  });

  it("update_bot on itself: the card shows the change, nothing happens before the yes, and no rule is stored", async () => {
    const { runId, card } = await ask("update_bot", { bot: chief.name, browser: true });
    expect(card).toMatchObject({ tool: "update_bot", reason: "confirm" });
    expect(card.summary).toBe(`Ändra boten ${chief.name}\nWebbläsare: på`);
    expect(((await martin.get(`/bots/${chief.id}`)).body.bot as Bot).browserEnabled).toBe(false);

    await decide(runId, card, "allow_always");
    expect(((await martin.get(`/bots/${chief.id}`)).body.bot as Bot).browserEnabled).toBe(true);
    expect(lastToolResult(t.script.requests.at(-1)!)).toMatch(/Ägaren sa ja\. Dina inställningar är ändrade: webbläsare på/);
    // "Tillåt alltid" stored no rule: the next change asks again.
    const second = await ask("update_bot", { bot: chief.name, browser: false });
    expect(second.card.summary).toContain("Webbläsare: av");
    await decide(second.runId, second.card, "deny");
    expect(((await martin.get(`/bots/${chief.id}`)).body.bot as Bot).browserEnabled).toBe(true);
    await martin.patch(`/bots/${chief.id}`, { browserEnabled: false });
  });

  it("update_bot on another of the owner's bots: name, label, area, instruction, model and apps", async () => {
    const helper = await martin.createBot(t, { selfCheck: "off" });
    const models = (await martin.get("/models")).body.models as { id: string; displayName: string }[];
    const other = models.find((m) => m.id !== helper.modelId) ?? models[0]!;
    const newName = `Ekonomen ${stamp}`;
    const { runId, card } = await ask("update_bot", {
      bot: helper.name.toUpperCase(),
      name: newName,
      label: "Ekonomi",
      area: "Fakturor och betalningar",
      instructions: "Du sköter fakturorna.",
      model: other.displayName,
      apps: [{ app: connectorName, access: "read" }],
    });
    expect(card.summary).toBe(
      [
        `Ändra boten ${helper.name.toUpperCase()}`,
        `Nytt namn: ${newName}`,
        "Etikett: Ekonomi",
        "Område: Fakturor och betalningar",
        `Modell: ${other.displayName}`,
        `${connectorName}: Läs`,
        "Instruktion:",
        "Du sköter fakturorna.",
      ].join("\n"),
    );
    await decide(runId, card, "allow_once");
    const after = (await martin.get(`/bots/${helper.id}`)).body.bot as Bot;
    expect(after).toMatchObject({ name: newName, label: "Ekonomi", area: "Fakturor och betalningar", instructions: "Du sköter fakturorna.", modelId: other.id });
    expect(await accessOf(helper.id)).toBe("read");
    // The change is the owner's in the log, with the bot that asked.
    const log = (await martin.get(`/bots/${helper.id}/events`)).body.events as { type: string; actorType: string; payload: Record<string, unknown> }[];
    expect(log.find((e) => e.type === "bot.updated")).toMatchObject({ actorType: "user", payload: { viaBotId: chief.id } });
  });

  it("problems go back to the bot without a card: unknown bot, a colleague's bot, unknown model or app, nothing to change", async () => {
    const colleagues = await fredrik.createBot(t, { selfCheck: "off" });
    const own = await martin.createBot(t, { selfCheck: "off" });
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ bot: "Finns inte", browser: true }, /ingen bot som heter "Finns inte"/],
      [{ bot: colleagues.name, browser: true }, /ingen bot som heter/],
      [{ bot: own.name, model: "ingen-sådan-modell" }, /ingen modell som heter "ingen-sådan-modell"\. Välj bland:/],
      [{ bot: own.name, apps: [{ app: "Ingen app", access: "read" }] }, /ingen app som heter "Ingen app"/],
      [{ bot: own.name }, /Ange vad som ska ändras/],
      [{ bot: own.name, name: chief.name }, /redan en bot som heter/],
    ];
    for (const [args, message] of cases) {
      t.script.reset();
      t.script.push(toolCall("update_bot", args), { text: "Ok." });
      const r = await martin.send(chief.id, "Ändra");
      await martin.waitForRun(r.runId!);
      expect(lastToolResult(t.script.requests.at(-1)!)).toMatch(message);
      expect(await pending(chief.id)).toHaveLength(0);
    }
    expect(((await fredrik.get(`/bots/${colleagues.id}`)).body.bot as Bot).browserEnabled).toBe(false);
  });

  it("create_bot: a card with everything; the bot exists only after the yes, with a thread of its own", async () => {
    const name = `Sporten ${stamp}`;
    const { runId, card } = await ask("create_bot", {
      name,
      label: "Sport",
      area: "Lokal idrott",
      instructions: "Du bevakar lokal idrott.",
      browser: true,
      apps: [{ app: connectorName, access: "read_write" }],
    });
    expect(card).toMatchObject({ tool: "create_bot", reason: "confirm" });
    expect(card.summary).toBe(
      [`Ny bot: ${name}`, "Etikett: Sport", "Område: Lokal idrott", "Webbläsare: på", `${connectorName}: Läs och skriv`, "Instruktion:", "Du bevakar lokal idrott."].join("\n"),
    );
    expect(await byName(name)).toBeUndefined();

    await decide(runId, card, "allow_once");
    const made = (await byName(name))!;
    expect(made).toMatchObject({ label: "Sport", area: "Lokal idrott", instructions: "Du bevakar lokal idrott.", browserEnabled: true, isPrimary: false });
    expect(await accessOf(made.id)).toBe("read_write");
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain(`Boten ${name} finns nu`);
    // It answers in its own thread (on the hub's default model, the demo model: nothing scripted).
    const hello = await martin.send(made.id, "Hej");
    expect((await martin.waitForRun(hello.runId!)).status).toBe("completed");

    // A denied proposal makes nothing, and a taken name never becomes a card.
    const denied = await ask("create_bot", { name: `Nekad ${stamp}` });
    await decide(denied.runId, denied.card, "deny");
    expect(await byName(`Nekad ${stamp}`)).toBeUndefined();
    t.script.reset();
    t.script.push(toolCall("create_bot", { name }), { text: "Ok." });
    const again = await martin.send(chief.id, "En till");
    await martin.waitForRun(again.runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toMatch(/redan en bot som heter/);
    expect(await pending(chief.id)).toHaveLength(0);
  });

  it("team_overview shows each bot's model and whether the browser is on", async () => {
    t.script.push(toolCall("team_overview"), { text: "Här." });
    const r = await martin.send(chief.id, "Läget?");
    await martin.waitForRun(r.runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toMatch(/Modell: .+\. Webbläsare: (på|av)/);
  });
});
