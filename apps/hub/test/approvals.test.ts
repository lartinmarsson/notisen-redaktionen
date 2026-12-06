import { ApprovalSchema } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

const email = (to = "test@example.com", subject = "Hej", body = "Hej där!") => ({
  toolCalls: [{ name: "send_email", args: { to, subject, body } }],
});

async function outbox(c: Client) {
  return (await c.get("/dev/outbox")).body.emails as { to: string; subject: string; body: string; runId: string }[];
}

async function parkEmail(c: Client, bot: { id: string }, args?: Parameters<typeof email>) {
  t.script.push(email(...(args ?? [])), { text: "Klart." });
  const { runId } = await c.send(bot.id, "Mejla test@example.com");
  await c.waitForRun(runId!, ["waiting_approval"]);
  const approvals = (await c.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals;
  expect(approvals).toHaveLength(1);
  return { runId: runId!, approval: ApprovalSchema.parse(approvals[0]) };
}

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;

describe("approvals for send_email", () => {
  it("parks the run; nothing is sent before approval; allow_once sends it", async () => {
    const bot = await martin.createBot(t);
    const ws = await martin.ws();
    const before = (await outbox(martin)).length;
    const { runId, approval } = await parkEmail(martin, bot);

    expect(approval.summary).toBe("Skicka mejl till test@example.com\nÄmne: Hej\n\nHej där!");
    expect(approval.arguments).toEqual({ to: "test@example.com", subject: "Hej", body: "Hej där!" });
    expect(approval.categories).toEqual(["send_external"]);
    await ws.waitFor((e) => e.type === "approval.created" && e.approval.id === approval.id);
    const b = (await martin.get(`/bots/${bot.id}`)).body.bot;
    expect(b.status).toBe("waiting");
    expect(b.attention).toBe(true);
    expect((await outbox(martin)).length).toBe(before);

    const res = await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_once" });
    expect(res.status).toBe(200);
    expect(res.body.approval.status).toBe("allowed_once");
    const run = await martin.waitForRun(runId);
    expect(run.status).toBe("completed");
    const mails = await outbox(martin);
    expect(mails.length).toBe(before + 1);
    expect(mails[0]).toMatchObject({ to: "test@example.com", subject: "Hej", body: "Hej där!", runId });
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("är skickat");
    await ws.waitFor((e) => e.type === "approval.resolved" && e.approval.id === approval.id);
    expect((await martin.get(`/bots/${bot.id}`)).body.bot.status).toBe("idle");
    ws.close();
  });

  it("edited arguments are validated and are what gets sent", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkEmail(martin, bot);
    const invalid = await martin.post(`/approvals/${approval.id}/decision`, {
      decision: "allow_once",
      arguments: { to: "inte-en-adress", subject: "Hej", body: "x" },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.message).toMatch(/ogiltiga/);

    const edited = { to: "annan@example.com", subject: "Ändrat ämne", body: "Ändrad text" };
    const res = await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_once", arguments: edited });
    expect(res.status).toBe(200);
    expect(res.body.approval.editedArguments).toEqual(edited);
    await martin.waitForRun(runId);
    const sent = (await outbox(martin)).find((m) => m.runId === runId)!;
    expect(sent).toMatchObject(edited);
    const detail = (await martin.get(`/runs/${runId}`)).body;
    expect(detail.toolCalls[0]).toMatchObject({ tool: "send_email", outcome: "ok", arguments: edited });
  });

  it("deny sends nothing and tells the model not to retry", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkEmail(martin, bot);
    await martin.post(`/approvals/${approval.id}/decision`, { decision: "deny" });
    const run = await martin.waitForRun(runId);
    expect(run.status).toBe("completed");
    expect((await outbox(martin)).some((m) => m.runId === runId)).toBe(false);
    const toolResult = lastToolResult(t.script.requests.at(-1)!);
    expect(toolResult).toContain("Ägaren nekade den här åtgärden");
    expect(toolResult).toContain("Försök inte igen");
    const detail = (await martin.get(`/runs/${runId}`)).body;
    expect(detail.toolCalls[0].outcome).toBe("denied");
  });

  it("allow_always stores an allow rule so the next call needs no approval", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkEmail(martin, bot);
    await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_always" });
    await martin.waitForRun(runId);
    const tools = (await martin.get(`/bots/${bot.id}/tools`)).body.tools;
    expect(tools.find((x: { name: string }) => x.name === "send_email")).toMatchObject({ rule: "allow", isDefaultRule: false });

    t.script.push(email("igen@example.com"), { text: "Skickat." });
    const second = await martin.waitForRun((await martin.send(bot.id, "Mejla igen")).runId!);
    expect(second.status).toBe("completed");
    expect((await outbox(martin)).some((m) => m.to === "igen@example.com")).toBe(true);
    expect((await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals).toHaveLength(0);
  });

  it("only the owner can see or decide; double decisions conflict", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkEmail(martin, bot);
    const asFredrik = await fredrik.post(`/approvals/${approval.id}/decision`, { decision: "allow_once" });
    expect(asFredrik.status).toBe(404);
    expect((await fredrik.get(`/approvals/${approval.id}`)).status).toBe(404);
    expect((await fredrik.get("/approvals")).body.approvals.some((a: { id: string }) => a.id === approval.id)).toBe(false);
    expect((await outbox(martin)).some((m) => m.runId === runId)).toBe(false);

    await martin.post(`/approvals/${approval.id}/decision`, { decision: "deny" });
    const again = await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_once" });
    expect(again.status).toBe(409);
    await martin.waitForRun(runId);
  });

  it("ask_once_per_run asks once and then allows the rest of the run", async () => {
    const bot = await martin.createBot(t);
    await martin.put(`/bots/${bot.id}/tools/send_email`, { rule: "ask_once_per_run" });
    t.script.push(email("a@example.com"), email("b@example.com"), { text: "Två mejl skickade." });
    const { runId } = await martin.send(bot.id, "Mejla två");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [approval] = (await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals;
    await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    const sent = (await outbox(martin)).filter((m) => m.runId === runId).map((m) => m.to);
    expect(sent.sort()).toEqual(["a@example.com", "b@example.com"]);
    expect((await martin.get(`/approvals?botId=${bot.id}`)).body.approvals).toHaveLength(1);
  });

  it("a new message closes the open approval without a decision (not a refusal) and steers the same run", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkEmail(martin, bot);
    const steer = await martin.send(bot.id, "Strunta i mejlet");
    expect(steer).toMatchObject({ runId, steered: true });
    const run = await martin.waitForRun(runId);
    expect(run.status).toBe("completed");
    const closed = ApprovalSchema.parse((await martin.get(`/approvals/${approval.id}`)).body.approval);
    // M6 step C: told apart from a real "Neka".
    expect(closed.status).toBe("cancelled");
    expect(closed.closedByMessage).toBe(true);
    expect(closed.resolutionNote).toBe("Stängdes utan beslut eftersom du skrev ett nytt meddelande.");
    const last = t.script.requests.at(-1)!;
    const told = lastToolResult(last);
    expect(told).not.toContain("Ägaren nekade");
    expect(told).toContain("stängdes utan beslut eftersom ägaren skrev ett nytt meddelande");
    expect(told).toContain("inte utförts");
    expect(told).toMatch(/Svara först på det nya meddelandet/);
    expect(told).toMatch(/kan tas upp igen/);
    expect(told).toMatch(/Skapa inte samma kort igen/);
    const call = (await martin.get(`/runs/${runId}`)).body.toolCalls.find((c: { tool: string }) => c.tool === "send_email");
    expect(call.outcome).toBe("aborted");
    expect(last.at(-1)).toMatchObject({ role: "user" });
    expect((last.at(-1) as { content: string }).content).toContain("Strunta i mejlet");
    expect((await outbox(martin)).some((m) => m.runId === runId)).toBe(false);
  });

  it("approvals expire after the TTL and the run ends with a message that the task waits", async () => {
    const bot = await martin.createBot(t);
    const { runId, approval } = await parkEmail(martin, bot);
    await t.hub.database.pool.query("update approvals set expires_at = now() - interval '1 minute' where id = $1", [approval.id]);
    await t.hub.ctx.engine.expireApprovals();
    expect((await martin.get(`/approvals/${approval.id}`)).body.approval.status).toBe("expired");
    const run = await martin.waitForRun(runId);
    expect(run.status).toBe("stopped");
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.at(-1).senderType).toBe("system");
    expect(messages.at(-1).text).toMatch(/Godkännandet gick ut efter 24 timmar.*Uppgiften väntar/s);
    expect((await outbox(martin)).some((m) => m.runId === runId)).toBe(false);
    expect((await martin.get(`/bots/${bot.id}`)).body.bot.status).toBe("idle");
  });

  it("delete_file needs approval by default; write_file does not", async () => {
    const bot = await martin.createBot(t);
    t.script.push(
      { toolCalls: [{ name: "write_file", args: { path: "a.txt", content: "hej" } }] },
      { toolCalls: [{ name: "delete_file", args: { path: "a.txt" } }] },
      { text: "Klart." },
    );
    const { runId } = await martin.send(bot.id, "skriv och radera");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [approval] = (await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals;
    expect(approval.tool).toBe("delete_file");
    expect(approval.summary).toBe("Radera filen a.txt i arbetsytan");
    await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls;
    expect(calls.map((c: { tool: string; outcome: string }) => `${c.tool}:${c.outcome}`)).toEqual(["write_file:ok", "delete_file:ok"]);
  });
});
