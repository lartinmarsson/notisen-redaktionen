import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runs } from "../src/db/schema.js";
import { MAX_STEPS } from "../src/engine/engine.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

describe("engine", () => {
  it("stop aborts a slow model call, keeps the partial text and marks the message stopped", async () => {
    const bot = await martin.createBot(t);
    const ws = await martin.ws();
    t.script.push({ chunks: ["Det här ", "tar tid"], hang: true });
    const { runId } = await martin.send(bot.id, "Skriv en roman");
    await ws.waitFor((e) => e.type === "message.delta" && e.delta === "tar tid");
    const res = await martin.post(`/runs/${runId}/stop`);
    expect(res.status).toBe(200);
    expect(res.body.run.status).toBe("stopped");
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.find((m: { senderType: string }) => m.senderType === "bot")).toMatchObject({ text: "Det här tar tid", status: "stopped" });
    expect((await martin.get(`/bots/${bot.id}`)).body.bot.status).toBe("idle");
    ws.close();
  });

  it("stop during a running tool aborts the tool; completed tools stay done", async () => {
    const bot = await martin.createBot(t);
    // A web server that never answers keeps web_fetch pending.
    const http = await import("node:http");
    const hanging = http.createServer(() => undefined);
    await new Promise<void>((r) => hanging.listen(0, "127.0.0.1", r));
    const port = (hanging.address() as { port: number }).port;
    t.script.push({
      toolCalls: [
        { name: "write_file", args: { path: "klar.txt", content: "redan gjort" } },
        { name: "web_fetch", args: { url: `http://127.0.0.1:${port}/` } },
      ],
    });
    const { runId } = await martin.send(bot.id, "Gör två saker");
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls;
      if (calls.some((c: { tool: string; outcome: string }) => c.tool === "web_fetch" && c.outcome === "running")) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    await martin.post(`/runs/${runId}/stop`);
    const detail = (await martin.get(`/runs/${runId}`)).body;
    expect(detail.run.status).toBe("stopped");
    expect(detail.toolCalls.map((c: { tool: string; outcome: string }) => `${c.tool}:${c.outcome}`)).toEqual([
      "write_file:ok",
      "web_fetch:aborted",
    ]);
    hanging.closeAllConnections();
    hanging.close();
  });

  it("a message during an active run steers that run instead of starting another", async () => {
    const bot = await martin.createBot(t);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inFirstCall = new Promise<void>((r) => (entered = r));
    t.script.push({ toolCalls: [{ name: "get_current_time", args: {} }], delayMs: 0 });
    // The second model call happens after the steering message was stored.
    t.script.push(() => ({ text: "Uppfattat, kortare." }));
    const origStream = t.script.streamTurn.bind(t.script);
    let calls = 0;
    t.script.streamTurn = async (req) => {
      calls += 1;
      if (calls === 1) {
        entered();
        await gate;
      }
      return origStream(req);
    };
    const first = await martin.send(bot.id, "Skriv en lång text");
    await inFirstCall;
    const second = await martin.send(bot.id, "Gör den kortare");
    expect(second).toMatchObject({ runId: first.runId, steered: true });
    release();
    const run = await martin.waitForRun(first.runId!);
    expect(run.status).toBe("completed");
    t.script.streamTurn = origStream;

    const secondCall = t.script.requests[1]!;
    const injected = secondCall.filter((m) => m.role === "user").map((m) => m.content);
    // A person's message carries when it was sent (stamps.ts).
    expect(injected[0]).toMatch(/^\[Skickat [^\]]+\]\nSkriv en lång text$/);
    expect(injected[1]).toContain("Nytt meddelande från Martin medan du arbetade");
    expect(injected[1]).toContain("Gör den kortare");
    // Injected after the tool result, before the next model call.
    expect(secondCall.at(-1)!.role).toBe("user");
    const allRuns = await t.hub.ctx.db.select().from(runs).where(eq(runs.botId, bot.id));
    expect(allRuns).toHaveLength(1);
  });

  it("a steering message arriving as the model finishes still gets answered in the same run", async () => {
    const bot = await martin.createBot(t);
    let sendDuring!: () => Promise<unknown>;
    t.script.push(() => {
      void sendDuring();
      return { text: "Första svaret.", delayMs: 50 };
    });
    t.script.push({ text: "Svar på tillägget." });
    sendDuring = () => martin.send(bot.id, "Ett tillägg");
    const { runId } = await martin.send(bot.id, "Fråga");
    const run = await martin.waitForRun(runId!);
    expect(run.status).toBe("completed");
    expect(run.steps).toBe(2);
    const texts = (await martin.get(`/bots/${bot.id}/messages`)).body.messages.map((m: { text: string }) => m.text);
    expect(texts).toContain("Svar på tillägget.");
    expect(await t.hub.ctx.db.select().from(runs).where(eq(runs.botId, bot.id))).toHaveLength(1);
  });

  it("concurrent messages never produce two active runs in one thread", async () => {
    const bot = await martin.createBot(t);
    for (let i = 0; i < 10; i++) t.script.push({ chunks: ["a", "b"], delayMs: 20 });
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => martin.send(bot.id, `Meddelande ${i}`)));
    const runIds = new Set(results.map((r) => r.runId));
    expect(runIds.size).toBe(1);
    expect(results.filter((r) => !r.steered)).toHaveLength(1);
    await martin.waitForRun([...runIds][0]!);
    // The database itself refuses a second active run in the thread.
    const [run] = await t.hub.ctx.db.select().from(runs).where(eq(runs.botId, bot.id));
    await t.hub.ctx.db.update(runs).set({ status: "running" }).where(eq(runs.id, run!.id));
    await expect(
      t.hub.ctx.db.insert(runs).values({ botId: bot.id, threadId: run!.threadId, trigger: "message", status: "queued" }),
    ).rejects.toThrow();
    await t.hub.ctx.db.update(runs).set({ status: "completed" }).where(eq(runs.id, run!.id));
    const active = await t.hub.ctx.db.select().from(runs).where(and(eq(runs.botId, bot.id), inArray(runs.status, ["queued", "running"])));
    expect(active).toHaveLength(0);
  });

  it(`fails the run after ${MAX_STEPS} steps`, async () => {
    const bot = await martin.createBot(t);
    for (let i = 0; i < MAX_STEPS + 2; i++) t.script.push({ toolCalls: [{ name: "get_current_time", args: {} }] });
    const run = await martin.waitForRun((await martin.send(bot.id, "Loopa")).runId!, undefined, 15000);
    expect(run.status).toBe("failed");
    expect(run.steps).toBe(MAX_STEPS);
    expect(run.error).toMatch(/efter 25 steg/);
    expect((await martin.get(`/bots/${bot.id}`)).body.bot.status).toBe("error");
  });

  it("a paused bot starts no runs and explains why", async () => {
    const bot = await martin.createBot(t);
    await martin.post(`/bots/${bot.id}/pause`);
    const res = await martin.send(bot.id, "Hallå?");
    expect(res.runId).toBeNull();
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.at(-1)).toMatchObject({ senderType: "system" });
    expect(messages.at(-1).text).toMatch(/är pausad/);
    await martin.post(`/bots/${bot.id}/resume`);
    expect((await martin.send(bot.id, "Nu då?")).runId).not.toBeNull();
  });

  it("deleting a bot requires its name and removes thread, memory and rules but keeps events", async () => {
    const bot = await martin.createBot(t, { name: "Raderas" });
    await martin.put(`/bots/${bot.id}/tools/send_email`, { rule: "allow" });
    t.script.push({ toolCalls: [{ name: "remember", args: { text: "x", scope: "bot" } }] }, { text: "ok" });
    await martin.waitForRun((await martin.send(bot.id, "kom ihåg x")).runId!);
    expect((await martin.del(`/bots/${bot.id}`, { confirmName: "fel" })).status).toBe(400);
    expect((await martin.del(`/bots/${bot.id}`, { confirmName: "Raderas" })).status).toBe(200);
    expect((await martin.get(`/bots/${bot.id}`)).status).toBe(404);
    const counts = await t.hub.database.pool.query(
      `select (select count(*) from threads where id = $2)::int as threads,
              (select count(*) from messages where thread_id = $2)::int as messages,
              (select count(*) from memory_notes where bot_id = $1)::int as notes,
              (select count(*) from tool_rules where bot_id = $1)::int as rules,
              (select count(*) from events where bot_id = $1)::int as events`,
      [bot.id, bot.threadId],
    );
    expect(counts.rows[0]).toMatchObject({ threads: 0, messages: 0, notes: 0, rules: 0 });
    expect(counts.rows[0].events).toBeGreaterThan(3);
  });
});
