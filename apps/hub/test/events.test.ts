import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
});
afterAll(() => t.close());

describe("activity log", () => {
  it("is append-only: UPDATE, DELETE and TRUNCATE are rejected by the database", async () => {
    const { db } = t.hub.ctx;
    const before = await db.execute(sql`select count(*)::int as n from events`);
    expect(before.rows[0]!.n).toBeGreaterThan(0);
    await expect(db.execute(sql`update events set type = 'x'`)).rejects.toThrow();
    await expect(db.execute(sql`delete from events`)).rejects.toThrow();
    await expect(db.execute(sql`truncate events`)).rejects.toThrow();
    const after = await db.execute(sql`select count(*)::int as n from events`);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    const failing = await t.hub.database.pool.query("delete from events").catch((e: Error) => e.message);
    expect(failing).toMatch(/append-only/);
  });

  it("logs logins, run start/end with model and cost, tool calls, approvals and lifecycle", async () => {
    const bot = await martin.createBot(t);
    t.script.push({ toolCalls: [{ name: "send_email", args: { to: "a@example.com", subject: "s", body: "b" } }] }, { text: "Klart." });
    const { runId } = await martin.send(bot.id, "Mejla");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [a] = (await martin.get(`/approvals?botId=${bot.id}`)).body.approvals;
    await martin.post(`/approvals/${a.id}/decision`, { decision: "allow_once" });
    await martin.waitForRun(runId!);
    await martin.post(`/bots/${bot.id}/pause`);

    const evs = (await martin.get(`/bots/${bot.id}/events?limit=200`)).body.events;
    const types = evs.map((e: { type: string }) => e.type);
    expect(types).toEqual(
      expect.arrayContaining(["bot.created", "run.started", "approval.created", "approval.decided", "tool.called", "run.finished", "bot.paused"]),
    );
    const finished = evs.find((e: { type: string }) => e.type === "run.finished");
    expect(finished.payload).toMatchObject({ status: "completed", tokensIn: 200, tokensOut: 40, costEstimated: false });
    const logins = (await martin.get("/admin/events?limit=200")).body.events.filter((e: { type: string }) => e.type === "auth.login");
    expect(logins.length).toBeGreaterThan(0);
  });
});

describe("demo model (no keys)", () => {
  it("turns phrases into tool calls and streams Swedish replies", async () => {
    const bot = await martin.createBot(t, { modelId: t.demoModelId });
    const r1 = await martin.waitForRun((await martin.send(bot.id, "kom ihåg att jag föredrar korta svar")).runId!);
    expect(r1.status).toBe("completed");
    const note = (await martin.get(`/memory?botId=${bot.id}`)).body.notes.find((n: { text: string }) => n.text === "Jag föredrar korta svar");
    // A style preference belongs to the recipient, even when the demo model
    // proposes sharing it because the sentence starts with "jag".
    expect(note).toMatchObject({ scope: "bot", botId: bot.id });
    const peer = await martin.createBot(t, { modelId: t.demoModelId });
    const otherNotes = (await martin.get(`/memory?botId=${peer.id}`)).body.notes;
    expect(otherNotes.some((n: { id: string }) => n.id === note.id)).toBe(false);

    const r2 = await martin.waitForRun((await martin.send(bot.id, "glöm korta svar")).runId!);
    expect((await martin.get(`/runs/${r2.id}`)).body.toolCalls[0]).toMatchObject({ tool: "forget", outcome: "ok" });

    const r3 = await martin.send(bot.id, "mejla test@example.com hej");
    await martin.waitForRun(r3.runId!, ["waiting_approval"]);
    const [a] = (await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals;
    expect(a.arguments).toEqual({ to: "test@example.com", subject: "Hej", body: "Hej" });
    await martin.post(`/approvals/${a.id}/decision`, { decision: "allow_once" });
    await martin.waitForRun(r3.runId!);

    const r4 = await martin.waitForRun((await martin.send(bot.id, "skriv fil demo.txt hej hej")).runId!);
    expect((await martin.get(`/runs/${r4.id}`)).body.toolCalls[0]).toMatchObject({ tool: "write_file", outcome: "ok" });

    const r5 = await martin.waitForRun((await martin.send(bot.id, "berätta något")).runId!);
    expect(r5.status).toBe("completed");
    const last = (await martin.get(`/bots/${bot.id}/messages`)).body.messages.at(-1);
    expect(last.text).toMatch(/^Du skrev: "berätta något"/);
  });
});
