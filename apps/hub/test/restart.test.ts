import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { notifications, runs, toolCalls } from "../src/db/schema.js";
import { privateThreadId } from "../src/services/bots.js";
import { startHub, type TestHub } from "./support/harness.js";
import { ScriptedProvider } from "./support/scripted-provider.js";

const hubs: TestHub[] = [];
afterAll(async () => {
  for (const h of hubs) await h.close().catch(() => undefined);
});

describe("hub restart", () => {
  it("links to an interrupted write once without retrying it or treating a pending approval as sent", async () => {
    const t = await startHub();
    hubs.push(t);
    const owner = await t.login("Martin");
    const bot = await owner.createBot(t);
    const { db, engine } = t.hub.ctx;
    const threadId = await privateThreadId(db, bot.id);
    const [run] = await db.insert(runs).values({
      botId: bot.id, threadId, trigger: "message", status: "running", startedAt: new Date(),
    }).returning();
    const base = { runId: run!.id, botId: bot.id, toolClass: "write" as const, categories: [], arguments: { text: "PRIVATE" } };
    await db.insert(toolCalls).values([
      { ...base, tool: "relay__create_post", modelCallId: "lost", outcome: "running" },
      { ...base, tool: "send_email", modelCallId: "unsent", outcome: "pending_approval" },
      { ...base, tool: "hub__article", modelCallId: "read", toolClass: "read", outcome: "running" },
    ]);

    await engine.recover();
    await engine.recover();
    await engine.idle();
    const [after] = await db.select().from(runs).where(eq(runs.botId, bot.id));
    expect(after).toMatchObject({ status: "failed", statusLine: "Avbrutet – kontrollera resultatet" });
    expect(after!.error).toContain("utan kvitto");
    expect(after!.error).toContain("Relay och på Facebook");
    expect(after!.error).not.toMatch(/PRIVATE|Skicka meddelandet igen/);
    const alerts = await db.select().from(notifications).where(eq(notifications.linkId, run!.id));
    expect(alerts).toMatchObject([{ kind: "run_failed", linkType: "run", userId: owner.user.id, body: after!.error }]);
    const calls = await db.select().from(toolCalls).where(eq(toolCalls.runId, run!.id));
    expect(calls).toHaveLength(3);
    expect(calls.every(c => c.outcome === "aborted")).toBe(true);
    expect(calls.filter(c => c.error?.includes("Kvitto saknas")).map(c => c.modelCallId)).toEqual(["lost"]);
    expect(t.script.requests).toHaveLength(0);
  });

  it("a parked run survives a restart and completes after approval on the new instance", async () => {
    const first = await startHub();
    hubs.push(first);
    const martin1 = await first.login("Martin");
    const bot = await martin1.createBot(first);
    first.script.push({ text: "Jag förbereder mejlet.", toolCalls: [{ name: "send_email", args: { to: "chef@example.com", subject: "Rapport", body: "Här är rapporten." } }] });
    const { runId } = await martin1.send(bot.id, "Mejla chefen rapporten");
    await martin1.waitForRun(runId!, ["waiting_approval"]);
    const [approval] = (await martin1.get("/approvals?status=pending")).body.approvals.filter((a: { runId: string }) => a.runId === runId);
    await first.close();

    // A fresh process: new app, new in-memory state, new scripted model, same database.
    const script = new ScriptedProvider();
    script.push({ text: "Rapporten är skickad till chefen." });
    const second = await startHub({ script });
    hubs.push(second);
    const martin2 = await second.login("Martin");
    expect((await martin2.get(`/runs/${runId}`)).body.run.status).toBe("waiting_approval");
    const res = await martin2.post(`/approvals/${approval.id}/decision`, { decision: "allow_once" });
    expect(res.status).toBe(200);

    const run = await martin2.waitForRun(runId!);
    expect(run.status).toBe("completed");
    expect(run.steps).toBe(2);
    const mails = (await martin2.get("/dev/outbox")).body.emails.filter((m: { runId: string }) => m.runId === runId);
    expect(mails).toHaveLength(1);
    // The resumed model call received the full conversation from the persisted state.
    const msgs = script.requests[0]!;
    // The person's message carries when it was sent (stamps.ts).
    expect(msgs.some((m) => m.role === "user" && /^\[Skickat .+\]\nMejla chefen rapporten$/.test(m.content))).toBe(true);
    expect(msgs.some((m) => m.role === "assistant" && m.toolCalls?.[0]?.name === "send_email")).toBe(true);
    expect(msgs.at(-1)).toMatchObject({ role: "tool" });
    const texts = (await martin2.get(`/bots/${bot.id}/messages`)).body.messages.map((m: { text: string }) => m.text);
    expect(texts).toEqual(["Mejla chefen rapporten", "Jag förbereder mejlet.", "Rapporten är skickad till chefen."]);
  });

  it("a run that was executing when the hub died is marked failed on boot", async () => {
    const first = await startHub();
    hubs.push(first);
    const martin = await first.login("Martin");
    const bot = await martin.createBot(first);
    first.script.push({ chunks: ["Jag skriver"], hang: true });
    const { runId } = await martin.send(bot.id, "Skriv långt");
    await martin.waitForRun(runId!, ["running"]);
    // Simulate a crash: the second instance boots while the run is still "running" in the DB.
    const second = await startHub();
    hubs.push(second);
    const martin2 = await second.login("Martin");
    const run = (await martin2.get(`/runs/${runId}`)).body.run;
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/Hubben startades om medan uppdraget pågick/);
    expect((await martin2.get(`/bots/${bot.id}`)).body.bot.status).toBe("error");
  });
});
