import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addConnector, enable, review } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let fake: FakeMcpServer;
let connector: { id: string; slug: string; name: string };
let botId: string;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fake = await startFakeMcp({ auth: "keys", keys: { "nyckel-demo": "martin" } });
  connector = await addConnector(martin, fake, { mode: "user_secret" });
  const bot = await martin.createBot(t, { modelId: t.demoModelId });
  botId = bot.id;
  await enable(martin, botId, connector.id, "read_write", "nyckel-demo");
  await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
  await review(martin, connector.id, "send_message", { toolClass: "write", categories: ["send_external"] });
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});

async function lastReply(): Promise<string> {
  const msgs = (await martin.get(`/bots/${botId}/messages`)).body.messages as { senderType: string; text: string }[];
  return msgs.filter((m) => m.senderType === "bot").at(-1)!.text;
}

describe("demo model: använd <verktyg> {json}", () => {
  it("calls a connector read tool through the gateway with the owner's credentials", async () => {
    const before = fake.calls.length;
    const { runId } = await martin.send(botId, "använd list_notes");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(fake.calls.slice(before)).toEqual([expect.objectContaining({ tool: "list_notes", account: "martin", args: {} })]);
    const reply = await lastReply();
    expect(reply).toContain(`Klart, ${connector.slug}__list_notes svarade:`);
    expect(reply).toContain("Anteckningar för martin");
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as { tool: string; connectorId: string | null }[];
    expect(calls.at(-1)).toMatchObject({ tool: `${connector.slug}__list_notes`, connectorId: connector.id });
  });

  it("a write tool goes through the approval card; allow once then a summary", async () => {
    const before = fake.calls.length;
    const { runId } = await martin.send(botId, `anropa ${connector.slug}__send_message {"to": "Anna", "text": "Hej från demon"}`);
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [card] = (await martin.get(`/approvals?status=pending&botId=${botId}`)).body.approvals;
    expect(card).toMatchObject({ tool: `${connector.slug}__send_message`, connectorId: connector.id, arguments: { to: "Anna", text: "Hej från demon" } });
    expect(fake.calls.length).toBe(before);
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(fake.calls.at(-1)).toMatchObject({ tool: "send_message", account: "martin", args: { to: "Anna", text: "Hej från demon" } });
    expect(await lastReply()).toContain("Skickat till Anna från martin.");
  });

  it("deny gives the usual reply and sends nothing", async () => {
    const before = fake.calls.length;
    const { runId } = await martin.send(botId, `använd send_message {"to": "Bo", "text": "Nej"}`);
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [card] = (await martin.get(`/approvals?status=pending&botId=${botId}`)).body.approvals;
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId!);
    expect(fake.calls.length).toBe(before);
    expect(await lastReply()).toBe("Okej, då låter jag bli.");
  });

  it("a tool the bot does not have is named, with the ones it has", async () => {
    const { runId } = await martin.send(botId, "använd finns_inte {}");
    await martin.waitForRun(runId!);
    const reply = await lastReply();
    expect(reply).toMatch(/^Verktyget finns_inte är inte tillgängligt för den här boten\. Tillgängliga verktyg: /);
    expect(reply).toContain(`${connector.slug}__list_notes`);
    expect(reply).toContain("remember");
  });

  it("access off removes the tool from the list", async () => {
    await martin.put(`/bots/${botId}/connectors/${connector.id}`, { access: "off" });
    const before = fake.calls.length;
    const { runId } = await martin.send(botId, "använd list_notes");
    await martin.waitForRun(runId!);
    expect(await lastReply()).toContain("Verktyget list_notes är inte tillgängligt");
    expect(fake.calls.length).toBe(before);
    await martin.put(`/bots/${botId}/connectors/${connector.id}`, { access: "read_write" });
  });

  it("invalid JSON and non-object arguments get a readable reply", async () => {
    const r1 = await martin.send(botId, `använd list_notes {"query": }`);
    await martin.waitForRun(r1.runId!);
    expect(await lastReply()).toContain(`Argumenten till ${connector.slug}__list_notes är inte giltig JSON`);
    const r2 = await martin.send(botId, "anropa list_notes [1, 2]");
    await martin.waitForRun(r2.runId!);
    expect(await lastReply()).toContain("ska vara ett JSON-objekt");
  });
});
