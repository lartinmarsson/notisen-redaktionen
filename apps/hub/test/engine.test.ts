import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runs } from "../src/db/schema.js";
import { COMPACT_EVERY, CUT_NOTE, compactTurns, KEEP_RECENT } from "../src/engine/compact.js";
import { CONTINUE_NOTE, FINAL_STEP_NOTE, MAX_STEPS, MAX_STEPS_OWNER_TASK } from "../src/engine/engine.js";
import { GOAL_EVERY_TOOLS, GOAL_NOTE, parseGoalAnswer } from "../src/engine/goal.js";
import type { ChatMessage } from "../src/providers/types.js";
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
    // The second model call happens after the steering message was stored; the third is the task's end.
    t.script.push(() => ({ text: "Uppfattat, kortare." }));
    t.script.push({ text: "Här är den korta texten." });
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

  /** Runs a bot that is in the middle of a tool job when Martin writes `interjection`; returns the run id. */
  async function interject(botId: string, interjection: string, afterwards: Parameters<typeof t.script.push>,
      task = "Leta fram 300 bolag"): Promise<string> {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inFirstCall = new Promise<void>((r) => (entered = r));
    t.script.push({ toolCalls: [{ name: "get_current_time", args: {} }], delayMs: 0 });
    t.script.push(...afterwards);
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
    const first = await martin.send(botId, task);
    await inFirstCall;
    await martin.send(botId, interjection);
    release();
    await martin.waitForRun(first.runId!);
    t.script.streamTurn = origStream;
    return first.runId!;
  }

  it.each([
    ["så byt till den", "Jag har bytt till den nya bilden."],
    ["Byt bilden", "**Klart.** Bilden är nu utbytt."],
    ["Ändra rubriken", "Rubriken är ändrad."],
  ])("keeps a single completed answer for the correction '%s'", async (steer, confirmation) => {
    const bot = await martin.createBot(t);
    const runId = await interject(bot.id, steer, [
      { text: confirmation },
      { text: "Ändringen är genomförd." },
    ], "Uppdatera artikeln.");
    expect((await martin.get(`/runs/${runId}`)).body.run.status).toBe("completed");
    expect(t.script.requests).toHaveLength(2);
    expect(t.script.remaining).toBe(1);
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.filter((m: { senderType: string }) => m.senderType === "bot")).toMatchObject([{ text: confirmation }]);
  });

  it.each([
    ["så byt till den", "Jag byter till den nu."],
    ["Byt bilden", "Jag har bytt bilden. Det återstår att kontrollera bylinen."],
    ["Byt bild även i nästa artikel", "Bilden är bytt."],
    ["Byt rubrik", "Jag har ändrat 1 av 3 rubriker."],
    ["Hur går det med bilden?", "Bilden är bytt."],
  ])("continues after an interim response or an additional request: %s / %s", async (steer, progress) => {
    const bot = await martin.createBot(t);
    await interject(bot.id, steer, [
      { text: progress },
      { toolCalls: [{ name: "get_current_time", args: {} }] },
      { text: "Alla artiklar är uppdaterade." },
    ], "Uppdatera tre artiklar.");
    expect(t.script.requests[2]!.at(-1)).toEqual({ role: "user", content: CONTINUE_NOTE });
    expect(t.script.requests).toHaveLength(4);
  });

  it("answering what the owner wrote in the middle of the work does not end the run: the bot is asked to go on", async () => {
    const bot = await martin.createBot(t);
    const runId = await interject(bot.id, "Hur många har du hittills?", [
      { text: "1 av 300 hittills." },
      { toolCalls: [{ name: "get_current_time", args: {} }] },
      { text: "Klart: 300 bolag." },
    ]);
    const detail = (await martin.get(`/runs/${runId}`)).body;
    expect(detail.run.status).toBe("completed");
    // The work went on after the answer: a second tool call, then the real end.
    expect(detail.toolCalls).toHaveLength(2);
    expect(t.script.requests).toHaveLength(4);
    expect(t.script.requests[2]!.at(-1)).toEqual({ role: "user", content: CONTINUE_NOTE });
    // Asked once: the last call has the note once.
    expect(t.script.requests[3]!.filter((m) => m.content === CONTINUE_NOTE)).toHaveLength(1);
    const texts = (await martin.get(`/bots/${bot.id}/messages`)).body.messages
      .filter((m: { senderType: string }) => m.senderType === "bot")
      .map((m: { text: string }) => m.text);
    expect(texts).toEqual(["1 av 300 hittills.", "Klart: 300 bolag."]);
  });

  it("a bot that acts on the interjection with a tool is not asked to go on", async () => {
    const bot = await martin.createBot(t);
    const runId = await interject(bot.id, "Ta med omsättning också", [
      { toolCalls: [{ name: "get_current_time", args: {} }] },
      { text: "Klart, med omsättning." },
    ]);
    expect((await martin.get(`/runs/${runId}`)).body.run.status).toBe("completed");
    expect(t.script.requests).toHaveLength(3);
    expect(t.script.requests.flat().some((m) => m.content === CONTINUE_NOTE)).toBe(false);
  });

  it("'stopp' in the middle of the work ends the run with the bot's answer", async () => {
    const bot = await martin.createBot(t);
    const runId = await interject(bot.id, "Stopp! Det räcker.", [{ text: "Jag stannar här." }]);
    const detail = (await martin.get(`/runs/${runId}`)).body;
    expect(detail.run.status).toBe("completed");
    expect(detail.toolCalls).toHaveLength(1);
    expect(t.script.requests).toHaveLength(2);
    expect(t.script.requests.flat().some((m) => m.content === CONTINUE_NOTE)).toBe(false);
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

  it(`the owner's own task goes on past ${MAX_STEPS} steps; at ${MAX_STEPS_OWNER_TASK} the last step answers without tools`, { timeout: 120_000 }, async () => {
    const bot = await martin.createBot(t);
    // The model would go on calling tools: the last step offers none and its text is the answer.
    for (let i = 0; i < MAX_STEPS_OWNER_TASK + 2; i++) {
      t.script.push((msgs) =>
        msgs.at(-1)?.content === FINAL_STEP_NOTE ? { text: "Det här hann jag." } : { toolCalls: [{ name: "get_current_time", args: {} }] },
      );
    }
    const run = await martin.waitForRun((await martin.send(bot.id, "Loopa")).runId!, undefined, 110_000);
    expect(run.status).toBe("completed");
    expect(run.steps).toBe(MAX_STEPS_OWNER_TASK);
    expect(t.script.offered.at(-1)).toEqual([]);
    expect(t.script.requests.at(-1)!.at(-1)).toEqual({ role: "user", content: FINAL_STEP_NOTE });
    expect(t.script.offered.at(-2)).toContain("get_current_time");
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.at(-1)).toMatchObject({ senderType: "bot", text: "Det här hann jag." });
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

describe("long runs: old tool results are cut in steps", () => {
  const page = (i: number, chars: number): ChatMessage[] => [
    { role: "assistant", content: null, toolCalls: [{ id: `c${i}`, name: "web_fetch", arguments: `{"url":"https://exempel.se/${i}"}` }] },
    { role: "tool", toolCallId: `c${i}`, content: `<verktygsresultat verktyg="web_fetch">
OBS
${"x".repeat(chars)}
</verktygsresultat>` },
  ];

  it("nothing is cut below the threshold; above it, all but the latest results are cut to their start", () => {
    const small = { turns: [{ role: "user", content: "Leta" } as ChatMessage, ...page(1, 4000), ...page(2, 4000)] };
    expect(compactTurns(small)).toBe(false);
    expect(small.turns.some((m) => (m.content ?? "").endsWith(CUT_NOTE))).toBe(false);

    const n = 12;
    const perPage = Math.ceil((COMPACT_EVERY * 4) / n) + 400;
    const big: { turns: ChatMessage[]; compactedAt?: number } = { turns: [{ role: "user", content: "Leta" }] };
    for (let i = 0; i < n; i++) big.turns.push(...page(i, perPage));
    expect(compactTurns(big)).toBe(true);
    const results = big.turns.filter((m) => m.role === "tool");
    const cut = results.filter((m) => (m.content as string).endsWith(CUT_NOTE));
    expect(cut).toHaveLength(n - KEEP_RECENT);
    // The wrapper is closed before the hub's note, and the calls keep their arguments.
    expect(cut[0]!.content).toMatch(/^<verktygsresultat verktyg="web_fetch">\nOBS\nx+\n<\/verktygsresultat>\n\[Hubbens anteckning\]/);
    expect(results.slice(-KEEP_RECENT).every((m) => (m.content as string).length > perPage)).toBe(true);
    expect(big.turns.filter((m) => m.role === "assistant")).toHaveLength(n);
    // In steps: the next page alone does not cut again (the cache holds until the turns have grown a whole step).
    const before = JSON.stringify(big.turns);
    big.turns.push(...page(99, perPage));
    expect(compactTurns(big)).toBe(false);
    expect(JSON.stringify(big.turns.slice(0, -2))).toBe(before);
  });
});

describe("long jobs: an answer short of the goal sends the bot back to work", () => {
  const work = (n: number) => Array.from({ length: n }, () => ({ toolCalls: [{ name: "get_current_time", args: {} }] }));
  async function withGoalCheck<T>(fn: () => Promise<T>): Promise<T> {
    const config = t.hub.ctx.config as { goalCheck: boolean };
    config.goalCheck = true;
    try {
      return await fn();
    } finally {
      config.goalCheck = false;
    }
  }
  const botTexts = async (botId: string) =>
    (await martin.get(`/bots/${botId}/messages`)).body.messages
      .filter((m: { senderType: string }) => m.senderType === "bot")
      .map((m: { text: string }) => m.text);

  it("short of the goal after much work: asked to go on; the report stays and the real end follows", async () => {
    const bot = await martin.createBot(t);
    t.script.push(...work(GOAL_EVERY_TOOLS), { text: "3 av 50 inlagda." }, { text: '{"nått": false}' }, ...work(2), { text: "50 av 50 inlagda." });
    const run = await withGoalCheck(async () => martin.waitForRun((await martin.send(bot.id, "Lägg in 50 bolag")).runId!, undefined, 30_000));
    expect(run.status).toBe("completed");
    expect(t.script.remaining).toBe(0);
    expect(t.script.requests.at(-1)!.some((m) => m.content === GOAL_NOTE)).toBe(true);
    // The check read the task and the answer, as data.
    const check = t.script.requests[GOAL_EVERY_TOOLS + 1]!;
    expect(check.map((m) => m.content).join("\n")).toMatch(/Lägg in 50 bolag[\s\S]*<botens_svar>\n3 av 50 inlagda\./);
    expect(await botTexts(bot.id)).toEqual(["3 av 50 inlagda.", "50 av 50 inlagda."]);
    // The check's cost is on the run; it is not a step.
    expect(run.timings?.some((x: { kind: string }) => x.kind === "goal")).toBe(true);
    expect(run.steps).toBe(GOAL_EVERY_TOOLS + 2 + 2);
  });

  it("goal reached, little work, or the check off: the answer ends the run as before", async () => {
    const bot = await martin.createBot(t);
    t.script.push(...work(GOAL_EVERY_TOOLS), { text: "50 av 50." }, { text: '{"nått": true}' });
    let run = await withGoalCheck(async () => martin.waitForRun((await martin.send(bot.id, "Lägg in 50 bolag")).runId!, undefined, 30_000));
    expect(run.status).toBe("completed");
    expect(t.script.remaining).toBe(0);

    // Fewer tool calls than GOAL_EVERY_TOOLS: no check at all.
    t.script.reset();
    t.script.push(...work(3), { text: "Klart." });
    run = await withGoalCheck(async () => martin.waitForRun((await martin.send(bot.id, "Kolla tre saker")).runId!));
    expect(run.status).toBe("completed");
    expect(t.script.requests).toHaveLength(4);

    // Switched off (the tests' default): no check.
    t.script.reset();
    t.script.push(...work(GOAL_EVERY_TOOLS), { text: "3 av 50." });
    run = await martin.waitForRun((await martin.send(bot.id, "Lägg in 50 bolag")).runId!, undefined, 30_000);
    expect(run.status).toBe("completed");
    expect(t.script.requests).toHaveLength(GOAL_EVERY_TOOLS + 1);
  });

  it("reads the check's answer", () => {
    expect(parseGoalAnswer('{"nått": false}')).toBe(false);
    expect(parseGoalAnswer('Svar: {"NÅTT":true}')).toBe(true);
    expect(parseGoalAnswer("vet inte")).toBeNull();
  });
});
