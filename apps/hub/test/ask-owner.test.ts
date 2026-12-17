import { ApprovalSchema } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { events } from "../src/db/schema.js";
import { defineTool } from "../src/gateway/types.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let moved = 0;
/** Test-only tool in a never-allowed category (G-06). */
const transferMoney = defineTool({
  name: "transfer_money",
  description: "Testverktyg: flytta pengar.",
  schema: z.object({ amount: z.number(), to: z.string() }),
  toolClass: "write",
  categories: ["move_money"],
  statusLine: () => "Flyttar pengar …",
  summarize: (a) => `Flytta ${a.amount} kr till ${a.to}`,
  async execute() {
    moved += 1;
    return "Pengarna är flyttade.";
  },
});

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub({ extraTools: [transferMoney] });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

const mail = { to: "kund@example.com", subject: "Svar", body: "Tack för kommentaren." };
const ask = (alternativ: unknown[], extra: Record<string, unknown> = {}) => ({
  toolCalls: [{ name: "ask_owner", args: { fraga: "Ska jag dölja kommentaren?", bakgrund: "Anna skrev: köp billiga klockor här", alternativ, ...extra } }],
});
const toolResults = (msgs: ChatMessage[]) => msgs.filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool").map((m) => m.content);

async function outbox(c: Client) {
  return (await c.get("/dev/outbox")).body.emails as { to: string; subject: string; body: string; runId: string }[];
}

async function parkAsk(c: Client, bot: { id: string }, alternativ: unknown[]) {
  t.script.push(ask(alternativ), { text: "Klart." });
  const { runId } = await c.send(bot.id, "Kolla kommentarerna");
  await c.waitForRun(runId!, ["waiting_approval"]);
  const pending = (await c.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals;
  expect(pending).toHaveLength(1);
  return { runId: runId!, approval: ApprovalSchema.parse(pending[0]) };
}

describe("ask_owner: a question with answers as buttons", () => {
  it("offers a real text-only choice when the owner asks a free bot for three buttons", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await martin.patch("/bots/" + bot.id, { autonomy: "free" });
    const options = ["Låt stå", "Dölj kommentaren", "Granska sammanhanget"].map(text => ({ text }));
    t.script.push(ask(options, { bakgrund: "Jag föreslår att vi låter kommentaren stå." }), { text: "Den får stå." });
    const { runId } = await martin.send(bot.id, "Ge mig tre knapp alternativ då");
    const run = await martin.waitForRun(runId!, ["waiting_approval", "completed", "failed"]);
    expect(t.script.offered[0]).toEqual(["ask_owner"]);
    const spec = t.script.offeredSpecs[0]!.find(s => s.name === "ask_owner");
    expect(JSON.stringify(spec)).not.toContain("verktyg");
    expect(run.status).toBe("waiting_approval");
    const card = (await martin.get("/approvals?status=pending&botId=" + bot.id)).body.approvals[0];
    expect(card.choice.alternatives).toMatchObject(options);
    expect((await martin.post("/approvals/" + card.id + "/decision", { decision: "allow_once", choice: 0 })).status).toBe(200);
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(toolResults(t.script.requests.at(-1)!).at(-1)).toContain("Ägaren valde: Låt stå.");
  });

  it("does not execute unsolicited calls on a request for buttons, even following an invalid card", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await martin.patch("/bots/" + bot.id, { autonomy: "free" });
    t.script.push(ask([{ text: "Ja" }]), {
      toolCalls: [{ name: "send_email", args: mail }, ...ask([{ text: "Ja" }, { text: "Nej" }]).toolCalls],
    });
    const { runId } = await martin.send(bot.id, "Visa mig tre knappar");
    expect((await martin.waitForRun(runId!, ["failed", "completed", "waiting_approval"])).status).toBe("failed");
    expect(t.script.offered[1]).toEqual(["ask_owner"]);
    expect((await outbox(martin)).filter(m => m.runId === runId)).toHaveLength(0);
  });

  it("free mode refuses approval payloads and circular requests about asking Lalle", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await martin.patch("/bots/" + bot.id, { autonomy: "free" });
    t.script.push(ask([{ text: "Skicka", verktyg: "send_email", argument: mail }, { text: "Avstå" }]),
      ask([{ text: "Ja" }, { text: "Nej" }], { fraga: "Ska kommentaren skickas till Lalle Legal?" }),
      ask([{ text: "Till Lalle" }, { text: "Nej" }], { fraga: "Ska jag skicka vidare?" }), { text: "Klart." });
    const { runId } = await martin.send(bot.id, "Granska kommentarerna");
    expect((await martin.waitForRun(runId!, ["completed", "failed", "waiting_approval"])).status).toBe("completed");
    expect((await martin.get("/approvals?status=pending&botId=" + bot.id)).body.approvals).toHaveLength(0);
    expect((await outbox(martin)).filter(m => m.runId === runId)).toHaveLength(0);
  });

  it("parks on a choice card; a plain answer is what the bot gets; nothing but a valid answer decides it", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkAsk(martin, bot, [{ text: "Ja, dölj" }, { text: "Nej" }]);
    expect(approval).toMatchObject({
      tool: "ask_owner",
      reason: "choice",
      summary: "Ska jag dölja kommentaren?",
      choice: {
        question: "Ska jag dölja kommentaren?",
        background: "Anna skrev: köp billiga klockor här",
        alternatives: [
          { text: "Ja, dölj", tool: null, action: null },
          { text: "Nej", tool: null, action: null },
        ],
        chosen: null,
      },
    });

    // Only an answer: no "allow always", no edited arguments, no answer missing or out of range.
    for (const body of [
      { decision: "allow_always", choice: 0 },
      { decision: "allow_once", choice: 0, arguments: { fraga: "x", alternativ: [] } },
      { decision: "allow_once" },
      { decision: "allow_once", choice: 2 },
    ]) {
      expect((await martin.post(`/approvals/${approval.id}/decision`, body)).status).toBe(400);
    }
    // Another person cannot see or answer it (S-12).
    expect((await fredrik.post(`/approvals/${approval.id}/decision`, { decision: "allow_once", choice: 0 })).status).toBe(404);

    const res = await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_once", choice: 1 });
    expect(res.status).toBe(200);
    expect(res.body.approval).toMatchObject({ status: "allowed_once", choice: { chosen: 1 } });
    expect((await martin.waitForRun(runId)).status).toBe("completed");
    const told = toolResults(t.script.requests.at(-1)!).at(-1)!;
    expect(told).toContain("Ägaren valde: Nej.");
    const detail = (await martin.get(`/runs/${runId}`)).body;
    expect(detail.toolCalls.map((c: { tool: string; outcome: string }) => [c.tool, c.outcome])).toEqual([["ask_owner", "ok"]]);
    // The log (admins read it): that a question was asked and which answer was chosen, never their text (U-04).
    const logged = await t.hub.ctx.db.select().from(events).where(eq(events.objectId, approval.id));
    const created = logged.find((e) => e.type === "approval.created")?.payload as Record<string, unknown>;
    expect(created).toMatchObject({ reason: "choice" });
    expect(created).not.toHaveProperty("question");
    const decided = logged.find((e) => e.type === "approval.decided")?.payload as { choice: Record<string, unknown> };
    expect(decided.choice).toEqual({ index: 1, tool: null });
    expect(JSON.stringify(logged.map((e) => e.payload))).not.toContain("dölja kommentaren");
    // A choice index is refused on any other card.
    t.script.push({ toolCalls: [{ name: "send_email", args: mail }] }, { text: "Ok." });
    const other = await martin.send(bot.id, "Mejla kunden");
    await martin.waitForRun(other.runId!, ["waiting_approval"]);
    const [card] = (await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals;
    expect((await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once", choice: 0 })).status).toBe(400);
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(other.runId!);
  });

  it("an answer with a write tool runs exactly that call once, with the click as its approval (no second card)", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkAsk(martin, bot, [
      { text: "Ja, svara", verktyg: "send_email", argument: mail },
      { text: "Nej" },
    ]);
    expect(approval.choice!.alternatives[0]).toMatchObject({ text: "Ja, svara", tool: "send_email" });
    expect(approval.choice!.alternatives[0]!.action).toContain("Skicka mejl till kund@example.com");
    expect((await outbox(martin)).some((m) => m.runId === runId)).toBe(false);

    await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_once", choice: 0 });
    expect((await martin.waitForRun(runId)).status).toBe("completed");
    const sent = (await outbox(martin)).filter((m) => m.runId === runId);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject(mail);
    // send_email's rule is "ask", yet no second card: the answer was its approval.
    expect((await martin.get(`/approvals?botId=${bot.id}`)).body.approvals).toHaveLength(1);
    const told = toolResults(t.script.requests.at(-1)!).at(-1)!;
    expect(told).toContain("Ägaren valde: Ja, svara.");
    expect(told).toContain("är skickat");
    const detail = (await martin.get(`/runs/${runId}`)).body;
    expect(detail.toolCalls.map((c: { tool: string; outcome: string }) => [c.tool, c.outcome])).toEqual([
      ["ask_owner", "ok"],
      ["send_email", "ok"],
    ]);
  });

  it("the chosen call goes through the gateway again: blocked after the question, it does not run", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkAsk(martin, bot, [
      { text: "Ja, svara", verktyg: "send_email", argument: mail },
      { text: "Nej" },
    ]);
    expect((await martin.put(`/bots/${bot.id}/tools/send_email`, { rule: "block" })).status).toBe(200);
    await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_once", choice: 0 });
    expect((await martin.waitForRun(runId)).status).toBe("completed");
    expect((await outbox(martin)).some((m) => m.runId === runId)).toBe(false);
    const told = toolResults(t.script.requests.at(-1)!).at(-1)!;
    expect(told).toContain("Ägaren valde: Ja, svara.");
    expect(told).toContain("spärrat");
  });

  it("bad answers fail at once, with the reason, and make no card", async () => {
    const bot = await martin.createBot(t);
    await martin.put(`/bots/${bot.id}/tools/get_current_time`, { rule: "block" });
    const no = { text: "Nej" };
    const bad = [
      [{ text: "Ja", verktyg: "finns_inte", argument: {} }, no],
      [{ text: "Ja", verktyg: "transfer_money", argument: { amount: 100, to: "x" } }, no],
      [{ text: "Ja", verktyg: "get_current_time", argument: {} }, no],
      [{ text: "Ja", verktyg: "send_email", argument: { to: "inte-en-adress", subject: "x", body: "x" } }, no],
      [{ text: "Ja", verktyg: "remember", argument: { text: "x" } }, no],
      [{ text: "Ja", argument: { x: 1 } }, no],
      [{ text: "Ja" }],
      [{ text: "A" }, { text: "B" }, { text: "C" }, { text: "D" }, { text: "E" }],
      [{ text: "" }, no],
    ];
    t.script.push(...bad.map((alts) => ask(alts)), { text: "Klart." });
    const { runId } = await martin.send(bot.id, "Kolla kommentarerna");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    const results = toolResults(t.script.requests.at(-1)!);
    expect(results).toHaveLength(bad.length);
    for (const r of results) expect(r).toContain("Fel:");
    expect(results[0]).toContain("finns_inte finns inte");
    expect(results[1]).toContain("spärrad och utförs aldrig");
    expect(results[2]).toContain("spärrat");
    expect(results[3]).toMatch(/ogiltiga argument för send_email/);
    expect(results[4]).toContain("kan inte köras från ett svar");
    expect(results[5]).toContain("argument utan verktyg");
    expect(results[6]).toMatch(/Ogiltiga argument/);
    expect(results[7]).toMatch(/Ogiltiga argument/);
    expect(results[8]).toMatch(/Ogiltiga argument/);
    expect((await martin.get(`/approvals?botId=${bot.id}`)).body.approvals).toHaveLength(0);
    expect(moved).toBe(0);
  });

  it("deny: the bot is told no answer was chosen; a message instead of a click steers the run", async () => {
    const bot = await martin.createBot(t);
    const first = await parkAsk(martin, bot, [{ text: "Ja" }, { text: "Nej" }]);
    await martin.post(`/approvals/${first.approval.id}/decision`, { decision: "deny" });
    expect((await martin.waitForRun(first.runId)).status).toBe("completed");
    expect(toolResults(t.script.requests.at(-1)!).at(-1)).toContain("Ägaren valde inget av svaren.");

    const second = await parkAsk(martin, bot, [{ text: "Ja" }, { text: "Nej" }]);
    const steer = await martin.send(bot.id, "Dölj den men svara inte");
    expect(steer).toMatchObject({ runId: second.runId, steered: true });
    expect((await martin.waitForRun(second.runId)).status).toBe("completed");
    const last = t.script.requests.at(-1)!;
    expect(toolResults(last).at(-1)).toContain("svarade med ett meddelande i stället för att välja");
    expect((last.at(-1) as { content: string }).content).toContain("Dölj den men svara inte");
  });
});
