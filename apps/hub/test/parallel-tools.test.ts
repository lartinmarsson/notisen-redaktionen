import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runs, toolCalls } from "../src/db/schema.js";
import type { Invocation } from "../src/gateway/gateway.js";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, enable, review } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * Speed: consecutive reads in one model turn that go straight through the gateway run at the same
 * time; everything else (writes, cards, browser, tool search …) runs one at a time as before.
 */
const DELAY = 700;

const hubs: TestHub[] = [];
let fake: FakeMcpServer;

beforeAll(async () => {
  fake = await startFakeMcp({
    auth: "keys",
    keys: { "nyckel-martin": "martin" },
    extraTools: [
      { name: "slow_a", description: "Läser A långsamt.", params: [], readOnly: true, delayMs: DELAY },
      { name: "slow_b", description: "Läser B långsamt.", params: [], readOnly: true, delayMs: DELAY },
      { name: "lookup", description: "Hämtar en post.", params: ["id"], readOnly: true,
        idempotent: true, destructive: false, delayMs: 350 },
    ],
  });
});
afterAll(async () => {
  for (const h of hubs) await h.close().catch(() => undefined);
  await fake.stop();
});

/** Two connectors on the same fake server (two sessions), each with the slow reads and a write that asks. */
async function setup(config: Parameters<typeof startHub>[0] = {}) {
  const t = await startHub(config);
  hubs.push(t);
  const martin = await t.login("Martin");
  // Every connector tool offered (no search_tools): the model may call them straight away.
  const bot = await martin.createBot(t, { selfCheck: "off", toolLoading: "all" });
  const cons = [];
  for (let i = 0; i < 2; i++) {
    const c = await addConnector(martin, fake, { mode: "user_secret" });
    await enable(martin, bot.id, c.id, "read_write", "nyckel-martin");
    for (const name of ["slow_a", "slow_b", "list_notes", "lookup"]) await review(martin, c.id, name, { toolClass: "read", categories: [] });
    await review(martin, c.id, "send_message", { toolClass: "write", categories: ["send_external"] });
    cons.push(c);
  }
  const [a, b] = cons as [(typeof cons)[0], (typeof cons)[0]];
  return { t, martin, bot, a, b };
}

const turnOf = (...calls: [string, Record<string, unknown>?][]) => ({
  toolCalls: calls.map(([name, args], i) => ({ name, args: args ?? {}, id: `c${i + 1}_${Math.random().toString(36).slice(2, 6)}` })),
});
const toolResults = (msgs: ChatMessage[]) => msgs.filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool");
const rows = (t: TestHub, runId: string) =>
  t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId)).orderBy(asc(toolCalls.createdAt));

async function timed(martin: Client, botId: string, text: string) {
  const started = Date.now();
  const { runId } = await martin.send(botId, text);
  const run = await martin.waitForRun(runId!, ["completed", "failed", "stopped", "waiting_approval"], 15_000);
  return { run, runId: runId!, ms: Date.now() - started };
}

describe("reads in one model turn run at the same time", () => {
  it("two connectors' reads: about the longest call, not the sum; results in the model's order", async () => {
    const { t, martin, bot, a, b } = await setup();
    t.script.push(turnOf([`${a.slug}__slow_a`], [`${b.slug}__slow_b`]), { text: "Klart." });
    fake.maxActive = 0;
    const { run, runId, ms } = await timed(martin, bot.id, "Läs båda");
    expect(run.status).toBe("completed");
    expect(fake.maxActive).toBe(2);
    // Both calls were in flight at once (maxActive). The wall clock only has to beat two calls in a row plus
    // the run's own overhead, which a loaded test server makes large.
    expect(ms).toBeLessThan(DELAY * 2 + 1500);
    const sent = t.script.requests[1]!;
    const assistant = sent.find((m) => m.role === "assistant" && m.toolCalls?.length) as Extract<ChatMessage, { role: "assistant" }>;
    const results = toolResults(sent);
    expect(results.map((r) => r.toolCallId)).toEqual(assistant.toolCalls!.map((c) => c.id));
    expect(results[0]!.content).toContain("ok slow_a");
    expect(results[1]!.content).toContain("ok slow_b");
    // Every call is logged through the gateway as usual.
    expect((await rows(t, runId)).map((r) => [r.tool, r.outcome])).toEqual(
      expect.arrayContaining([
        [`${a.slug}__slow_a`, "ok"],
        [`${b.slug}__slow_b`, "ok"],
      ]),
    );
    // Connector content taints the run as before.
    const [row] = await t.hub.ctx.db.select({ state: runs.state, tainted: runs.tainted }).from(runs).where(eq(runs.id, runId));
    expect(row!.tainted).toBe(true);
  });

  it.each([false, true])("limits reviewed independent lookups on one remote session (parallelTools=%s)", async parallelTools => {
    const { t, martin, bot, a } = await setup({ config: { parallelTools } });
    const name = `${a.slug}__lookup`;
    const turn = turnOf(...Array.from({ length: 6 }, (_, id): [string, { id: string }] => [name, { id: String(id) }]));
    t.script.push(turn, { text: "Klart." });
    fake.maxActive = 0;
    const { run, runId, ms } = await timed(martin, bot.id, "Läs sex poster");
    console.info("Six reads, parallelTools=%s, %d ms", parallelTools, ms);
    expect(run.status).toBe("completed");
    expect(fake.maxActive).toBe(parallelTools ? 3 : 1);
    expect((await rows(t, runId)).filter(r => r.outcome === "ok")).toHaveLength(6);
    expect(toolResults(t.script.requests.at(-1)!).map(r => r.toolCallId)).toEqual(turn.toolCalls.map(c => c.id));
  });

  it("rechecks the reviewed definition before using a concurrent slot", async () => {
    const { t, martin, bot, a } = await setup();
    const name = `${a.slug}__lookup`;
    const gateway = t.hub.ctx.gateway;
    const original = gateway.concurrency.bind(gateway);
    const preflight = vi.spyOn(gateway, "concurrency").mockImplementation(async inv => {
      const decision = await original(inv);
      if (decision?.parallelRead) decision.parallelRead.hash = "stale";
      return decision;
    });
    try {
      t.script.push(turnOf([name, { id: "1" }], [name, { id: "2" }]), { text: "Verktyget har ändrats." });
      fake.maxActive = 0;
      const { runId } = await timed(martin, bot.id, "Läs båda");
      expect(fake.maxActive).toBe(0);
      expect((await rows(t, runId)).map(r => r.outcome)).toEqual(["refused", "refused"]);
    } finally {
      preflight.mockRestore();
    }
  });

  it("keeps repeated lookups and mixed sessions serial", async () => {
    const { t, martin, bot, a } = await setup();
    const name = `${a.slug}__lookup`;
    for (const turn of [turnOf([name, { id: "1" }], [name, { id: "1" }]),
      turnOf([name, { id: "2" }], [`${a.slug}__slow_a`], [name, { id: "3" }])]) {
      t.script.push(turn, { text: "Klart." });
      fake.maxActive = 0;
      const { run } = await timed(martin, bot.id, "Kontrollera posterna");
      expect(run.status).toBe("completed");
      expect(fake.maxActive).toBe(1);
    }
  });

  it("two ordinary reads on the same connector run one after the other", async () => {
    const { t, martin, bot, a } = await setup();
    t.script.push(turnOf([`${a.slug}__slow_a`], [`${a.slug}__slow_b`]), { text: "Klart." });
    fake.maxActive = 0;
    const { run } = await timed(martin, bot.id, "Läs två från samma");
    expect(run.status).toBe("completed");
    expect(fake.maxActive).toBe(1);
    const results = toolResults(t.script.requests[1]!);
    expect(results.map((r) => r.content.includes("slow_a"))).toEqual([true, false]);
  });

  it("with parallelTools off the calls run one at a time, as before", async () => {
    const { t, martin, bot, a, b } = await setup({ config: { parallelTools: false } });
    t.script.push(turnOf([`${a.slug}__slow_a`], [`${b.slug}__slow_b`]), { text: "Klart." });
    fake.maxActive = 0;
    const { run, ms } = await timed(martin, bot.id, "Läs båda i tur och ordning");
    expect(run.status).toBe("completed");
    expect(fake.maxActive).toBe(1);
    expect(ms).toBeGreaterThanOrEqual(DELAY * 2);
  });

  it("a read and a write that asks: the read runs, the write parks as before; the later reads run together after the decision", async () => {
    const { t, martin, bot, a, b } = await setup();
    const send = `${a.slug}__send_message`;
    t.script.push(turnOf([`${a.slug}__list_notes`], [send, { to: "Anna", text: "Hej" }], [`${a.slug}__slow_a`], [`${b.slug}__slow_b`]), {
      text: "Klart.",
    });
    const { run, runId } = await timed(martin, bot.id, "Läs och skicka");
    expect(run.status).toBe("waiting_approval");
    const parked = await rows(t, runId);
    expect(parked.map((r) => [r.tool, r.outcome])).toEqual([
      [`${a.slug}__list_notes`, "ok"],
      [send, "pending_approval"],
    ]);
    const [card] = (await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals;
    fake.maxActive = 0;
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId, undefined, 15_000)).status).toBe("completed");
    expect(fake.maxActive).toBe(2);
    const results = toolResults(t.script.requests.at(-1)!);
    expect(results).toHaveLength(4);
    expect(results[1]!.content).toContain("Skickat till Anna");
    expect(results[2]!.content).toContain("ok slow_a");
    expect(results[3]!.content).toContain("ok slow_b");
  });

  it("a connector read and then web_fetch to an address nobody wrote: the fetch is not grouped and the leak guard asks", async () => {
    const { t, martin, bot, a } = await setup();
    t.script.push(turnOf([`${a.slug}__slow_a`], ["web_fetch", { url: "http://127.0.0.1:9/inte-sedd?d=1" }]));
    const { run, runId } = await timed(martin, bot.id, "Läs och hämta");
    expect(run.status).toBe("waiting_approval");
    const [first, second] = await rows(t, runId);
    expect(first).toMatchObject({ tool: `${a.slug}__slow_a`, outcome: "ok" });
    expect(second).toMatchObject({ tool: "web_fetch", outcome: "pending_approval" });
    const card = (await martin.get("/approvals?status=pending")).body.approvals.find((x: { runId: string }) => x.runId === runId);
    expect(card.reason).toBe("external_content");
    await martin.post(`/runs/${runId}/stop`);
  });

  it("stopping during a group aborts every call and keeps nothing of the group", async () => {
    const { t, martin, bot, a, b } = await setup();
    t.script.push(turnOf([`${a.slug}__slow_a`], [`${b.slug}__slow_b`]), { text: "Ska inte nås." });
    const { runId } = await martin.send(bot.id, "Läs båda, men jag stoppar");
    // Wait until both calls are running.
    const deadline = Date.now() + 5000;
    while ((await rows(t, runId!)).filter((r) => r.outcome === "running").length < 2) {
      if (Date.now() > deadline) throw new Error("calls never started");
      await new Promise((r) => setTimeout(r, 20));
    }
    expect((await martin.post(`/runs/${runId}/stop`)).status).toBe(200);
    const run = await martin.waitForRun(runId!, ["stopped"]);
    expect(run.status).toBe("stopped");
    expect((await rows(t, runId!)).map((r) => r.outcome)).toEqual(["aborted", "aborted"]);
    // The model was never asked again (no second turn with half the results).
    expect(t.script.requests).toHaveLength(1);
  });
});

describe("a call in a group that parks after all", () => {
  it("keeps the results before it, parks on it, and runs the later reads again when the run goes on", async () => {
    const { t, martin, bot, a, b } = await setup();
    // Simulate a rule changed between the gateway's yes and the call: the write is let into the group.
    const spy = vi.spyOn(t.hub.ctx.gateway, "concurrency").mockImplementation(async (inv) => ({ lane: `call:${inv.call.id}`, taints: true }));
    const send = `${a.slug}__send_message`;
    try {
      t.script.push(turnOf([`${b.slug}__slow_b`], [send, { to: "Anna", text: "Hej" }], [`${a.slug}__slow_a`]), { text: "Klart." });
      const { run, runId } = await timed(martin, bot.id, "Läs, skicka, läs");
      expect(run.status).toBe("waiting_approval");
      const [card] = (await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals;
      await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
      expect((await martin.waitForRun(runId, undefined, 15_000)).status).toBe("completed");
      // The model gets each result exactly once, in its order.
      const results = toolResults(t.script.requests.at(-1)!);
      expect(results.map((r) => r.content.match(/ok slow_[ab]|Skickat till Anna/)?.[0])).toEqual(["ok slow_b", "Skickat till Anna", "ok slow_a"]);
      // The log shows the later read twice: the first result was dropped when the run parked.
      expect((await rows(t, runId)).filter((r) => r.tool === `${a.slug}__slow_a`).map((r) => r.outcome)).toEqual(["ok", "ok"]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("ToolGateway.concurrency: only reads that go straight through", () => {
  it("refuses browser, tool search, skills, bot-to-bot, memory, code, images and writes; allows web_fetch untainted", async () => {
    const { t, martin, bot, a } = await setup();
    await martin.patch(`/bots/${bot.id}`, { browserEnabled: true });
    const base: Omit<Invocation, "call"> = {
      runId: crypto.randomUUID(),
      botId: bot.id,
      ownerId: martin.user.id,
      threadId: crypto.randomUUID(),
      signal: new AbortController().signal,
      humanSourceMessageId: null,
      approvedOnceTools: [],
      tainted: false,
    };
    const q = (name: string, args: Record<string, unknown> = {}, extra: Partial<Invocation> = {}) =>
      t.hub.ctx.gateway.concurrency({ ...base, ...extra, call: { id: "x", name, arguments: JSON.stringify(args) } });
    for (const [name, args] of [
      ["browser_open", { url: "https://example.com" }],
      ["browser_read", {}],
      ["browser_screenshot", {}],
      ["search_tools", { query: "mejl" }],
      ["use_skill", { name: "x" }],
      ["ask_bot", { bot: "x", question: "y" }],
      ["remember", { text: "x" }],
      ["run_code", { code: "1" }],
      ["create_image", { prompt: "x" }],
      ["send_email", { to: "a@example.com", subject: "x", body: "y" }],
      [`${a.slug}__send_message`, { to: "x", text: "y" }],
    ] as [string, Record<string, unknown>][]) {
      expect(await q(name, args), name).toBeNull();
    }
    expect(await q("web_fetch", { url: "https://example.com/a" })).toEqual({ lane: "call:x", taints: true });
    expect(await q(`${a.slug}__list_notes`)).toEqual({ lane: `connector:${a.id}`, taints: true });
    // Tainted and an address nobody wrote or read: the leak guard would ask, so it runs alone.
    expect(await q("web_fetch", { url: "https://example.com/a" }, { tainted: true })).toBeNull();
    expect(await q("web_fetch", { url: "https://example.com/a" }, { tainted: true, seenUrls: ["https://example.com/a"] })).not.toBeNull();
    // With tool search, a connector tool not found yet is refused by invoke: not grouped.
    expect(await q(`${a.slug}__list_notes`, {}, { toolSearch: true, foundTools: [] })).toBeNull();
  });
});
