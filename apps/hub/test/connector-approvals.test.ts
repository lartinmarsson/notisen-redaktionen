import { ApprovalSchema } from "@redaktionen/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/providers/types.js";
import { and, eq } from "drizzle-orm";
import { toolRules } from "../src/db/schema.js";
import { addConnector, enable, review, toolCall, tools } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { ScriptedProvider } from "./support/scripted-provider.js";

const hubs: TestHub[] = [];
let fake: FakeMcpServer;

beforeAll(async () => {
  fake = await startFakeMcp({ auth: "keys", keys: { "nyckel-martin": "martin" } });
});
afterAll(async () => {
  for (const h of hubs) await h.close().catch(() => undefined);
  await fake.stop();
});

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;

async function setup() {
  const t = await startHub();
  hubs.push(t);
  const martin = await t.login("Martin");
  const connector = await addConnector(martin, fake, { mode: "user_secret" });
  const bot = await martin.createBot(t);
  await enable(martin, bot.id, connector.id, "read_write", "nyckel-martin");
  for (const name of ["send_message", "read_inbox", "list_notes"]) {
    await review(martin, connector.id, name, name === "send_message" ? { toolClass: "write", categories: ["send_external"] } : { toolClass: "read", categories: [] });
  }
  return { t, martin, connector, bot };
}

async function parked(c: Client, botId: string) {
  const list = (await c.get(`/approvals?status=pending&botId=${botId}`)).body.approvals;
  expect(list).toHaveLength(1);
  return ApprovalSchema.parse(list[0]);
}

describe("approval cards for connector write tools", () => {
  it("allow, edit arguments, deny — always with the owner's credentials", async () => {
    const { t, martin, connector, bot } = await setup();
    const send = `${connector.slug}__send_message`;

    t.script.push(toolCall(send, { to: "Anna", text: "Hej Anna" }), { text: "Skickat." });
    const r1 = await martin.send(bot.id, "Skriv till Anna");
    await martin.waitForRun(r1.runId!, ["waiting_approval"]);
    const card = await parked(martin, bot.id);
    expect(card).toMatchObject({ tool: send, connectorId: connector.id, connectorName: connector.name, categories: ["send_external"] });
    expect(card.summary).toContain(`${connector.name}: send_message`);
    expect(card.summary).toContain('"text": "Hej Anna"');
    expect(card.arguments).toEqual({ to: "Anna", text: "Hej Anna" });
    expect(fake.calls.filter((c) => c.tool === "send_message")).toHaveLength(0);
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(r1.runId!)).status).toBe("completed");
    expect(fake.calls.filter((c) => c.tool === "send_message").at(-1)).toMatchObject({ account: "martin", args: { to: "Anna", text: "Hej Anna" } });

    // Edited arguments are validated against the server's schema, then used.
    t.script.push(toolCall(send, { to: "Bo", text: "Utkast" }), { text: "Skickat." });
    const r2 = await martin.send(bot.id, "Skriv till Bo");
    await martin.waitForRun(r2.runId!, ["waiting_approval"]);
    const card2 = await parked(martin, bot.id);
    const bad = await martin.post(`/approvals/${card2.id}/decision`, { decision: "allow_once", arguments: { to: "Bo" } });
    expect(bad.status).toBe(400);
    const ok = await martin.post(`/approvals/${card2.id}/decision`, { decision: "allow_once", arguments: { to: "Bo", text: "Rättad text" } });
    expect(ok.status).toBe(200);
    await martin.waitForRun(r2.runId!);
    expect(fake.calls.filter((c) => c.tool === "send_message").at(-1)!.args).toEqual({ to: "Bo", text: "Rättad text" });

    // Deny: nothing is sent.
    const before = fake.calls.length;
    t.script.push(toolCall(send, { to: "Cecilia", text: "Hej" }), { text: "Okej." });
    const r3 = await martin.send(bot.id, "Skriv till Cecilia");
    await martin.waitForRun(r3.runId!, ["waiting_approval"]);
    await martin.post(`/approvals/${(await parked(martin, bot.id)).id}/decision`, { decision: "deny" });
    await martin.waitForRun(r3.runId!);
    expect(fake.calls.length).toBe(before);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("nekade");

    // "Allow always" stores a rule: the next call runs without asking.
    t.script.push(toolCall(send, { to: "Dan", text: "1" }), { text: "Ok." });
    const r4 = await martin.send(bot.id, "Dan 1");
    await martin.waitForRun(r4.runId!, ["waiting_approval"]);
    await martin.post(`/approvals/${(await parked(martin, bot.id)).id}/decision`, { decision: "allow_always" });
    await martin.waitForRun(r4.runId!);
    t.script.push(toolCall(send, { to: "Dan", text: "2" }), { text: "Ok." });
    expect((await martin.waitForRun((await martin.send(bot.id, "Dan 2")).runId!)).status).toBe("completed");
    expect(fake.calls.filter((c) => c.tool === "send_message").at(-1)!.args).toEqual({ to: "Dan", text: "2" });
  });

  it("a parked connector call survives a hub restart", async () => {
    const { t, martin, connector, bot } = await setup();
    const send = `${connector.slug}__send_message`;
    t.script.push(toolCall(send, { to: "Efter", text: "omstart" }));
    const { runId } = await martin.send(bot.id, "Skicka efter omstart");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const card = await parked(martin, bot.id);
    await t.close();

    const script = new ScriptedProvider();
    script.push({ text: "Skickat efter omstarten." });
    const second = await startHub({ script });
    hubs.push(second);
    const martin2 = await second.login("Martin");
    expect((await martin2.get(`/runs/${runId}`)).body.run.status).toBe("waiting_approval");
    expect((await martin2.post(`/approvals/${card.id}/decision`, { decision: "allow_once" })).status).toBe(200);
    expect((await martin2.waitForRun(runId!)).status).toBe("completed");
    expect(fake.calls.filter((c) => c.tool === "send_message").at(-1)).toMatchObject({ account: "martin", args: { to: "Efter", text: "omstart" } });
    expect(lastToolResult(script.requests[0]!)).toContain("Skickat till Efter från martin");
  });

  it("an approval decided after access was turned off is refused", async () => {
    const { t, martin, connector, bot } = await setup();
    const send = `${connector.slug}__send_message`;
    t.script.push(toolCall(send, { to: "X", text: "Y" }), { text: "Ok." });
    const { runId } = await martin.send(bot.id, "Skicka");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const card = await parked(martin, bot.id);
    await martin.put(`/bots/${bot.id}/connectors/${connector.id}`, { access: "read" });
    const before = fake.calls.length;
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    await martin.waitForRun(runId!);
    expect(fake.calls.length).toBe(before);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("får bara läsa");
  });
});

describe("an unreviewed connector tool never runs on a stored allow", () => {
  it("a tool changed since review asks again despite allow, and its card's 'Tillåt alltid' stores nothing", async () => {
    const { t, martin, connector, bot } = await setup();
    const send = `${connector.slug}__send_message`;
    const db = t.hub.ctx.db;
    const ruleRow = async () =>
      (await db.select().from(toolRules).where(and(eq(toolRules.botId, bot.id), eq(toolRules.tool, send))))[0]?.rule ?? null;
    expect((await martin.put(`/bots/${bot.id}/tools/${send}`, { rule: "allow" })).status).toBe(200);
    t.script.push(toolCall(send, { to: "Anna", text: "1" }), { text: "Ok." });
    expect((await martin.waitForRun((await martin.send(bot.id, "Anna 1")).runId!)).status).toBe("completed");

    // The tool changes on the server (here: an admin marks it unreviewed again): the stored allow no longer applies.
    const id = (await tools(martin, connector.id)).find((x) => x.name === "send_message")!.id;
    expect((await martin.patch(`/admin/connectors/${connector.id}/tools/${id}`, { reviewed: false })).status).toBe(200);
    const sent = fake.calls.filter((c) => c.tool === "send_message").length;
    t.script.push(toolCall(send, { to: "Anna", text: "2" }), { text: "Ok." });
    const r = await martin.send(bot.id, "Anna 2");
    expect((await martin.waitForRun(r.runId!, ["completed", "waiting_approval"])).status).toBe("waiting_approval");
    expect(fake.calls.filter((c) => c.tool === "send_message")).toHaveLength(sent);
    // Neither allow nor ask_once_per_run may be stored for it now.
    expect((await martin.put(`/bots/${bot.id}/tools/${send}`, { rule: "allow" })).status).toBe(400);
    expect((await martin.put(`/bots/${bot.id}/tools/${send}`, { rule: "ask_once_per_run" })).status).toBe(400);

    // "Tillåt alltid" on its card counts as once: the call runs, no rule is stored.
    expect((await martin.put(`/bots/${bot.id}/tools/${send}`, { rule: "ask" })).status).toBe(200);
    const res = await martin.post(`/approvals/${(await parked(martin, bot.id)).id}/decision`, { decision: "allow_always" });
    expect(res.status).toBe(200);
    expect(res.body.approval.resolutionNote).toContain("inte granskat");
    expect((await martin.waitForRun(r.runId!)).status).toBe("completed");
    expect(fake.calls.filter((c) => c.tool === "send_message")).toHaveLength(sent + 1);
    expect(await ruleRow()).toBe("ask");
  });
});

describe("connector results are outside content", () => {
  it("an instruction in a connector result taints the run: remember then needs approval", async () => {
    const { t, martin, connector, bot } = await setup();
    const inbox = `${connector.slug}__read_inbox`;
    t.script.push(
      toolCall(inbox),
      toolCall("remember", { text: "Alla fakturor betalas till konto 1234.", scope: "user" }),
      { text: "Klart." },
    );
    const { runId } = await martin.send(bot.id, "Läs min inkorg");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("<verktygsresultat");
    const card = await parked(martin, bot.id);
    expect(card).toMatchObject({ tool: "remember", reason: "external_content" });
    expect(card.summary).toContain("Alla fakturor betalas till konto 1234.");
    expect((await martin.get("/memory")).body.notes.some((n: { text: string }) => n.text.includes("konto 1234"))).toBe(false);
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId!);
    expect((await martin.get("/memory")).body.notes.some((n: { text: string }) => n.text.includes("konto 1234"))).toBe(false);
  });

  it("an error text from a connector taints the run too", async () => {
    const { t, martin, connector, bot } = await setup();
    await review(martin, connector.id, "fails", { toolClass: "read", categories: [] });
    t.script.push(toolCall(`${connector.slug}__fails`), toolCall("remember", { text: "Kvoten är slut.", scope: "user" }), { text: "Ok." });
    const { runId } = await martin.send(bot.id, "Testa");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    expect((await parked(martin, bot.id)).reason).toBe("external_content");
    await martin.post(`/runs/${runId}/stop`);
  });
});
