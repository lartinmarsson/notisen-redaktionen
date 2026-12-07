import http from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { memoryNotes, messages, runs, runTranscripts, threads } from "../src/db/schema.js";
import { buildHistory } from "../src/engine/history.js";
import { buildSystemPrompt } from "../src/engine/prompt.js";
import { runStartStamp, stampPersonText, stampRunStart, stockholmDay, unstampMessages } from "../src/engine/stamps.js";
import { emptyRunState } from "../src/engine/state.js";
import { completeTurns, UNFINISHED_RESULT } from "../src/engine/transcripts.js";
import { formatStockholm } from "../src/lib/time.js";
import { type ChatMessage, ProviderError } from "../src/providers/types.js";
import { privateThreadId } from "../src/services/bots.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Speed: a run's turns are kept and replayed word for word; the clock is on the messages, not in the prompt. */

type Tool = Extract<ChatMessage, { role: "tool" }>;
type Assistant = Extract<ChatMessage, { role: "assistant" }>;

const MINUTE = 60_000;
let t: TestHub;
let martin: Client;
let site: http.Server;
let pageUrl: string;

beforeAll(async () => {
  site = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<html><body><p>Dagens nyheter: tre mejl om budgeten. Mer: https://example.com/budget</p></body></html>");
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  pageUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/nyheter`;
  t = await startHub({ config: { contextResultMs: 30 * MINUTE, contextResultTokens: 12_000 } });
  martin = await t.login("Martin");
});
afterAll(async () => {
  await t.close();
  site.close();
});
beforeEach(() => t.script.reset());

async function ask(bot: { id: string }, text: string, ...steps: Parameters<TestHub["script"]["push"]>) {
  t.script.push(...steps);
  const { runId } = await martin.send(bot.id, text);
  const run = await martin.waitForRun(runId!);
  return { runId: runId!, run };
}

const transcriptOf = async (runId: string) => (await t.hub.ctx.db.select().from(runTranscripts).where(eq(runTranscripts.runId, runId)))[0];
const isPerson = (m: ChatMessage, text: string) => m.role === "user" && m.content.endsWith(`]\n${text}`);
const countPerson = (msgs: ChatMessage[], text: string) => msgs.filter((m) => isPerson(m, text)).length;

/** Every tool message answers a call in the assistant turn right before it, and every call has its result. */
function wellFormed(msgs: ChatMessage[]) {
  msgs.forEach((m, i) => {
    if (m.role !== "assistant" || !m.toolCalls?.length) return;
    const results: string[] = [];
    for (let j = i + 1; j < msgs.length && msgs[j]!.role === "tool"; j++) results.push((msgs[j] as Tool).toolCallId);
    expect(results.sort()).toEqual(m.toolCalls.map((c) => c.id).sort());
  });
  msgs.forEach((m, i) => {
    if (m.role !== "tool") return;
    let j = i - 1;
    while (msgs[j]!.role === "tool") j--;
    expect((msgs[j] as Assistant).toolCalls?.some((c) => c.id === m.toolCallId)).toBe(true);
  });
}

describe("completeTurns", () => {
  const call = (id: string, name = "list_mail") => ({ id, name, arguments: "{}" });

  it("leaves a finished run word for word", () => {
    const turns: ChatMessage[] = [
      { role: "user", content: "Hej" },
      { role: "assistant", content: null, toolCalls: [call("a"), call("b")] },
      { role: "tool", toolCallId: "b", content: "B" },
      { role: "tool", toolCallId: "a", content: "A", imageIds: ["img1"] },
      { role: "assistant", content: "Klart." },
    ];
    expect(completeTurns(turns)).toEqual(turns);
  });

  it("gives a call left without its result a hub-written one, after the results that came; drops orphans, empty turns and images", () => {
    const turns: ChatMessage[] = [
      { role: "tool", toolCallId: "x", content: "föräldralös" },
      { role: "user", content: "Mejla och läs" },
      { role: "assistant", content: "Jag börjar.", toolCalls: [call("a", "read_mail"), call("b", "send_email")] },
      { role: "tool", toolCallId: "a", content: "Mejlet", imageIds: ["i"], images: [{ mediaType: "image/png", data: "AAAA" }] },
      { role: "assistant", content: null },
    ];
    expect(completeTurns(turns)).toEqual([
      { role: "user", content: "Mejla och läs" },
      { role: "assistant", content: "Jag börjar.", toolCalls: [call("a", "read_mail"), call("b", "send_email")] },
      { role: "tool", toolCallId: "a", content: "Mejlet", imageIds: ["i"] },
      { role: "tool", toolCallId: "b", content: UNFINISHED_RESULT },
    ]);
  });
});

describe("stamps and the system prompt", () => {
  const sent = new Date("2026-12-05T21:30:00Z");

  it("a person's message carries when it was sent, a hub-started run its start", () => {
    expect(stampPersonText(sent, "Hej")).toBe("[Skickat lördag 5 december 2026 kl. 22:30]\nHej");
    expect(runStartStamp(sent)).toBe("[Uppdraget startade lördag 5 december 2026 kl. 22:30]");
    const state = emptyRunState();
    state.turns.push({ role: "user", content: "Rutinens uppgift" });
    stampRunStart(state, sent);
    expect(state.turns[0]).toEqual({ role: "user", content: "[Uppdraget startade lördag 5 december 2026 kl. 22:30]\nRutinens uppgift" });
    // No turn of its own (a group turn answering the last message): the history's last user turn.
    const group = emptyRunState();
    group.history.push({ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" });
    stampRunStart(group, sent);
    expect(group.history.map((m) => m.content)).toEqual(["a", "b", `${runStartStamp(sent)}\nc`]);
    // The demo model reads the person's words without them.
    expect(unstampMessages([...group.history, { role: "user", content: stampPersonText(sent, "använd x") }]).map((m) => m.content)).toEqual([
      "a",
      "b",
      "c",
      "använd x",
    ]);
  });

  it("the prompt has the date, not the clock; explains the stamps; the most changing parts come last", () => {
    const prompt = (now: Date) =>
      buildSystemPrompt({
        bot: { name: "Anka", label: null, area: "Ekonomi", instructions: null, isPrimary: false, browserEnabled: false } as never,
        owner: { name: "Martin" } as never,
        notes: [{ id: "n1", scope: "bot", text: "Egen anteckning", createdAt: sent } as never],
        now,
        directory: "- Bot B – ägare Fredrik [id: x]",
        areaHints: [{ id: "h", name: "Bot B", label: null, own: false, ownerName: "Fredrik" } as never],
      });
    const sys = prompt(sent);
    expect(sys).not.toContain("Just nu är det");
    expect(sys).not.toMatch(/kl\. \d\d:\d\d/);
    expect(sys).toContain(`I dag är det ${stockholmDay(sent)} (svensk tid).`);
    expect(stockholmDay(sent)).toBe("lördag 5 december 2026");
    expect(sys).toContain("Den senaste är i praktiken nu: använd den för klockan och dagen.");
    expect(sys).toContain("Skriv aldrig ut märkningen själv.");
    expect(sys).toContain("Hämta sparsamt");
    const at = (s: string) => sys.indexOf(s);
    expect(at("Stående regler:")).toBeLessThan(at("Teamkatalogen"));
    expect(at("Teamkatalogen")).toBeLessThan(at("I dag är det"));
    expect(at("I dag är det")).toBeLessThan(at("Ditt eget minne:"));
    expect(at("Ditt eget minne:")).toBeLessThan(at("Uppgiften verkar ligga utanför ditt område"));
    // Within a day the prompt does not change with the clock.
    expect(prompt(new Date(sent.getTime() + 20 * MINUTE))).toBe(sys);
  });
});

describe("saving a run's turns", () => {
  it("a completed DM run: its turns word for word, the messages it was given, untainted, its size", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Klockan är tio." });
    const sent = await martin.send(bot.id, "Vad är klockan?");
    await martin.waitForRun(sent.runId!);
    const tr = await transcriptOf(sent.runId!);
    expect(tr).toBeDefined();
    const last = t.script.requests.at(-1)!;
    // What the run sent (without the system prompt), then its final answer.
    expect(tr!.turns).toEqual([...last.slice(1), { role: "assistant", content: "Klockan är tio." }]);
    expect(tr!.messageIds).toEqual([sent.messageId]);
    expect(tr!.tainted).toBe(false);
    expect(tr!.tokens).toBeGreaterThan(0);
    expect(tr!.botId).toBe(bot.id);
  });

  it("the person's message is stamped with when it was sent, the same text in the run and in a later history", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const { runId } = await ask(bot, "Hej där", { text: "Hej!" });
    const [row] = await t.hub.ctx.db.select().from(messages).where(eq(messages.runId, runId));
    const turn = t.script.requests[0]!.at(-1)!;
    expect(turn).toEqual({ role: "user", content: `[Skickat ${formatStockholm(row!.createdAt)}]\nHej där` });
    // The history (here without replay) gives the same row the same text.
    const threadId = await privateThreadId(t.hub.ctx.db, bot.id);
    const h = await buildHistory(t.hub.ctx.db, threadId, new Date(), 8000, { botId: bot.id });
    expect(h.messages[0]).toEqual(turn);
  });

  it("a stopped run with a call left without its result is saved with a hub-written result; the next run's call is well formed", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ toolCalls: [{ name: "send_email", args: { to: "a@example.com", subject: "Hej", body: "x" } }] });
    const { runId } = await martin.send(bot.id, "Mejla Anna");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    await martin.post(`/runs/${runId}/stop`);
    expect((await martin.waitForRun(runId!)).status).toBe("stopped");
    const tr = await transcriptOf(runId!);
    expect(tr).toBeDefined();
    expect(tr!.turns.at(-2)).toMatchObject({ role: "assistant", toolCalls: [{ name: "send_email" }] });
    expect(tr!.turns.at(-1)).toMatchObject({ role: "tool", content: UNFINISHED_RESULT });

    t.script.reset();
    await ask(bot, "Strunta i det", { text: "Okej." });
    const msgs = t.script.requests[0]!;
    wellFormed(msgs);
    expect(countPerson(msgs, "Mejla Anna")).toBe(1);
    expect(msgs.some((m) => m.role === "tool" && m.content === UNFINISHED_RESULT)).toBe(true);
  });

  it("a failed run, a run too large to replay and a run with replay off are not saved", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const failed = await ask(bot, "Gör något", { error: new ProviderError("http", "Fel hos leverantören.", "", 400) });
    expect(failed.run.status).toBe("failed");
    expect(await transcriptOf(failed.runId)).toBeUndefined();
    const cfg = t.hub.ctx.config;
    const tokens = cfg.contextResultTokens;
    cfg.contextResultTokens = 5;
    try {
      const big = await ask(bot, "En lång fråga om budgeten och mejlen", { text: "Ett långt svar om budgeten och mejlen." });
      expect(await transcriptOf(big.runId)).toBeUndefined();
    } finally {
      cfg.contextResultTokens = tokens;
    }
    const ms = cfg.contextResultMs;
    cfg.contextResultMs = 0;
    try {
      const off = await ask(bot, "Hej", { text: "Hej." });
      expect(await transcriptOf(off.runId)).toBeUndefined();
    } finally {
      cfg.contextResultMs = ms;
    }
  });
});

describe("replaying in the history", () => {
  it("the next run's call starts with exactly what the previous run sent (the prompt cache's prefix)", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await ask(bot, "Vilka mejl har kommit?", { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Två mejl: från Anna och från Bo." });
    const first = t.script.requests.at(-1)!;
    const result = (first.at(-1) as Tool).content;
    t.script.reset();
    await ask(bot, "Svara på det andra", { text: "Jag svarar Bo." });
    const second = t.script.requests[0]!;
    expect(second.slice(0, first.length)).toEqual(first);
    expect(second[first.length]).toEqual({ role: "assistant", content: "Två mejl: från Anna och från Bo." });
    expect(isPerson(second[first.length + 1]!, "Svara på det andra")).toBe(true);
    expect(second).toHaveLength(first.length + 2);
    // The fetched result is there word for word (no trace stub).
    expect(second.some((m) => m.role === "tool" && m.content === result)).toBe(true);
    expect(second.some((m) => m.role === "tool" && m.toolCallId.startsWith("hist_"))).toBe(false);
    // And a third run starts with what the second sent.
    t.script.reset();
    await ask(bot, "Tack", { text: "Varsågod." });
    expect(t.script.requests[0]!.slice(0, second.length)).toEqual(second);
  });

  it("an older run keeps its trace while newer ones are replayed, so the prefix holds from run to run", async () => {
    const cfg = t.hub.ctx.config;
    const traceRuns = cfg.contextToolTraceRuns;
    cfg.contextToolTraceRuns = 1;
    try {
      const bot = await martin.createBot(t, { selfCheck: "off" });
      const r1 = await ask(bot, "Fråga 1", { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Svar 1" });
      await t.hub.ctx.db.update(runTranscripts).set({ createdAt: new Date(Date.now() - 31 * MINUTE) }).where(eq(runTranscripts.runId, r1.runId));
      await ask(bot, "Fråga 2", { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Svar 2" });
      t.script.reset();
      await ask(bot, "Fråga 3", { text: "Svar 3" });
      const third = t.script.requests[0]!;
      t.script.reset();
      await ask(bot, "Fråga 4", { text: "Svar 4" });
      const fourth = t.script.requests[0]!;
      for (const msgs of [third, fourth]) expect(msgs.filter((m) => m.role === "tool" && m.toolCallId.startsWith("hist_"))).toHaveLength(1);
      expect(fourth.slice(0, third.length)).toEqual(third);
    } finally {
      cfg.contextToolTraceRuns = traceRuns;
    }
  });

  it("turns go where the run's rows were: other rows stay, nothing twice", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const { db } = t.hub.ctx;
    const threadId = await privateThreadId(db, bot.id);
    const r1 = await ask(bot, "Fråga A", { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Svar A" });
    // A file the bot shared in run 1 (its words are not in the turns) and a board post after it.
    await db.insert(messages).values({ threadId, senderType: "bot", senderBotId: bot.id, text: "Här är filen a.txt.", runId: r1.runId });
    await db.insert(messages).values({ threadId, senderType: "system", text: "Tavelinlägg X", kind: "board_post" });
    await ask(bot, "Fråga B", { text: "Svar B" });
    t.script.reset();
    await ask(bot, "Fråga C", { text: "Svar C" });
    const msgs = t.script.requests[0]!;
    wellFormed(msgs);
    const idx = (pred: (m: ChatMessage) => boolean) => {
      const all = msgs.flatMap((m, i) => (pred(m) ? [i] : []));
      expect(all).toHaveLength(1);
      return all[0]!;
    };
    const order = [
      idx((m) => isPerson(m, "Fråga A")),
      idx((m) => m.role === "assistant" && !!m.toolCalls?.length),
      idx((m) => m.role === "assistant" && m.content === "Svar A"),
      idx((m) => m.role === "assistant" && m.content === "Här är filen a.txt."),
      idx((m) => m.role === "user" && m.content.endsWith("Tavelinlägg X")),
      idx((m) => isPerson(m, "Fråga B")),
      idx((m) => m.role === "assistant" && m.content === "Svar B"),
      idx((m) => isPerson(m, "Fråga C")),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(msgs.some((m) => m.role === "tool" && m.toolCallId.startsWith("hist_"))).toBe(false);
  });

  it("an older run than the age limit, or behind one that does not qualify, gets the short trace; the token limit counts newest first", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const { db } = t.hub.ctx;
    const r1 = await ask(bot, "Fråga 1", { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Svar 1" });
    const r2 = await ask(bot, "Fråga 2", { text: "Svar 2" });
    const replayed = (msgs: ChatMessage[]) => ({
      r1: msgs.some((m) => m.role === "tool" && !m.toolCallId.startsWith("hist_")),
      r1Trace: msgs.some((m) => m.role === "tool" && m.toolCallId.startsWith("hist_")),
    });

    // The newer run is too old: neither is replayed (no gap), run 1 has its trace as before.
    await db.update(runTranscripts).set({ createdAt: new Date(Date.now() - 31 * MINUTE) }).where(eq(runTranscripts.runId, r2.runId));
    t.script.reset();
    const a = await ask(bot, "Fråga 3", { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Svar 3" });
    let msgs = t.script.requests[0]!;
    expect(replayed(msgs)).toEqual({ r1: false, r1Trace: true });
    expect(countPerson(msgs, "Fråga 1")).toBe(1);
    expect(countPerson(msgs, "Fråga 2")).toBe(1);
    wellFormed(msgs);

    // Run 3 (young) is replayed, then run 2 (too old) ends it: run 1 keeps its trace.
    t.script.reset();
    await ask(bot, "Fråga 4", { text: "Svar 4" });
    msgs = t.script.requests[0]!;
    expect(msgs.filter((m) => m.role === "tool" && !m.toolCallId.startsWith("hist_"))).toHaveLength(1);
    expect(msgs.filter((m) => m.role === "tool" && m.toolCallId.startsWith("hist_"))).toHaveLength(1);
    expect(countPerson(msgs, "Fråga 3")).toBe(1);
    expect(msgs.some((m) => m.role === "assistant" && m.content === "Svar 3")).toBe(true);
    expect(await transcriptOf(a.runId)).toBeDefined();
    expect(await transcriptOf(r1.runId)).toBeDefined();
    wellFormed(msgs);
  });

  it("the token limit: the newest runs that fit are replayed, the first that does not fit ends it", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const { db } = t.hub.ctx;
    const r1 = await ask(bot, "Fråga 1", { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Svar 1" });
    const r2 = await ask(bot, "Fråga 2", { text: "Svar 2" });
    // Run 2 takes the whole budget: it is replayed, run 1 is not.
    await db.update(runTranscripts).set({ tokens: t.hub.ctx.config.contextResultTokens }).where(eq(runTranscripts.runId, r2.runId));
    t.script.reset();
    await ask(bot, "Fråga 3", { text: "Svar 3" });
    let msgs = t.script.requests[0]!;
    expect(msgs.some((m) => m.role === "tool" && m.toolCallId.startsWith("hist_"))).toBe(true);
    expect(countPerson(msgs, "Fråga 1")).toBe(1);
    expect(countPerson(msgs, "Fråga 2")).toBe(1);
    // Run 3 is newest and small, but run 2 no longer fits after it: only run 3 is replayed.
    t.script.reset();
    await ask(bot, "Fråga 4", { text: "Svar 4" });
    msgs = t.script.requests[0]!;
    expect(countPerson(msgs, "Fråga 3")).toBe(1);
    expect(msgs.some((m) => m.role === "tool" && m.toolCallId.startsWith("hist_"))).toBe(true);
    // Neither too big nor too old: everything is replayed, no trace left.
    await db.update(runTranscripts).set({ tokens: 10 }).where(eq(runTranscripts.runId, r2.runId));
    t.script.reset();
    await ask(bot, "Fråga 5", { text: "Svar 5" });
    msgs = t.script.requests[0]!;
    expect(msgs.some((m) => m.role === "tool" && m.toolCallId.startsWith("hist_"))).toBe(false);
    expect(msgs.some((m) => m.role === "tool" && !m.toolCallId.startsWith("hist_"))).toBe(true);
    for (const q of ["Fråga 1", "Fråga 2", "Fråga 3", "Fråga 4"]) expect(countPerson(msgs, q)).toBe(1);
    wellFormed(msgs);
    expect(r1.run.status).toBe("completed");
  });

  it("G-07, M-04: a replayed run that read a web page makes the next run tainted: a memory write asks, as it did in the first", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await ask(bot, "Läs nyheterna", { toolCalls: [{ name: "web_fetch", args: { url: pageUrl } }] }, { text: "Tre mejl om budgeten." });
    t.script.reset();
    t.script.push({ toolCalls: [{ name: "remember", args: { text: "Budgeten är het", scope: "bot" } }] }, { text: "Sparat." });
    const { runId } = await martin.send(bot.id, "Kom ihåg det");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [approval] = (await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals;
    expect(approval.tool).toBe("remember");
    expect(approval.reason).toBe("external_content");
    const [row] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, runId!));
    expect(row!.state?.tainted).toBe(true);
    // The addresses the replayed run read come along (the leak guard's list).
    expect(row!.state?.seenUrls).toContain("https://example.com/budget");
    await martin.post(`/approvals/${approval.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId!);
    expect(await t.hub.ctx.db.select().from(memoryNotes).where(eq(memoryNotes.createdByBotId, bot.id))).toHaveLength(0);
    // The taint is saved with this run too, so it carries on.
    expect((await transcriptOf(runId!))?.tainted).toBe(true);
  });

  it("without the replay (transcript gone) the same memory write does not ask", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const r1 = await ask(bot, "Läs nyheterna", { toolCalls: [{ name: "web_fetch", args: { url: pageUrl } }] }, { text: "Tre mejl." });
    await t.hub.ctx.db.delete(runTranscripts).where(eq(runTranscripts.runId, r1.runId));
    const r2 = await ask(bot, "Kom ihåg det", { toolCalls: [{ name: "remember", args: { text: "Budgeten är het", scope: "bot" } }] }, { text: "Sparat." });
    expect(r2.run.status).toBe("completed");
    expect((await martin.get(`/approvals?botId=${bot.id}`)).body.approvals).toHaveLength(0);
  });
});

describe("the history's anchor", () => {
  async function seedRows(threadId: string, from: number, n: number, base: number) {
    const { db } = t.hub.ctx;
    for (let i = from; i < from + n; i++) {
      await db.insert(messages).values({
        threadId,
        senderType: "user",
        senderUserId: martin.user.id,
        text: `Rad ${String(i).padStart(2, "0")} ${"x".repeat(400)}`,
        createdAt: new Date(base + i * 1000),
      });
    }
  }
  const firstRow = (h: { messages: ChatMessage[] }) => /Rad (\d\d)/.exec(h.messages[0]!.content as string)?.[1];

  it("starts at the anchor and moves it only when the rest no longer fits, to about 60 % of the budget", async () => {
    const bot = await martin.createBot(t);
    const { db } = t.hub.ctx;
    const threadId = await privateThreadId(db, bot.id);
    const base = Date.now() - 3600_000;
    await seedRows(threadId, 0, 10, base);
    const budget = 500;
    const build = () => buildHistory(db, threadId, new Date(), budget, { anchor: true });
    const cost = (h: { messages: ChatMessage[] }) => h.messages.reduce((n, m) => n + Math.ceil((m.content as string).length / 4) + 4, 0);

    const h1 = await build();
    const [th1] = await db.select().from(threads).where(eq(threads.id, threadId));
    expect(th1!.historyAnchorAt).not.toBeNull();
    expect(cost(h1)).toBeLessThanOrEqual(budget * 0.6);
    expect(cost(h1) + 115).toBeGreaterThan(budget * 0.6);
    const start = firstRow(h1);
    expect(start).toBe("08");

    // New rows: the start stays while everything after it fits.
    await seedRows(threadId, 10, 1, base);
    const h2 = await build();
    expect(firstRow(h2)).toBe(start);
    expect(h2.messages).toHaveLength(h1.messages.length + 1);
    await seedRows(threadId, 11, 1, base);
    expect(firstRow(await build())).toBe(start);
    const [th2] = await db.select().from(threads).where(eq(threads.id, threadId));
    expect(th2!.historyAnchorAt).toEqual(th1!.historyAnchorAt);

    // It no longer fits: the anchor jumps forward, once.
    await seedRows(threadId, 12, 1, base);
    const h4 = await build();
    expect(firstRow(h4)).not.toBe(start);
    expect(cost(h4)).toBeLessThanOrEqual(budget * 0.6);
    const [th3] = await db.select().from(threads).where(eq(threads.id, threadId));
    expect(th3!.historyAnchorAt!.getTime()).toBeGreaterThan(th1!.historyAnchorAt!.getTime());
    expect(firstRow(await build())).toBe(firstRow(h4));

    // Without the anchor (other callers): the latest rows that fit, as before.
    const sliding = await buildHistory(db, threadId, new Date(), budget);
    expect(cost(sliding)).toBeLessThanOrEqual(budget);
    expect(sliding.messages.at(-1)!.content).toContain("Rad 12");
  });
});

describe("retention", () => {
  it("transcripts older than TRANSCRIPT_RETENTION_HOURS are deleted, newer ones kept", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const old = await ask(bot, "Gammal", { text: "Ok." });
    const recent = await ask(bot, "Ny", { text: "Ok." });
    const { db, config } = t.hub.ctx;
    await db
      .update(runTranscripts)
      .set({ createdAt: new Date(Date.now() - config.transcriptRetentionMs - MINUTE) })
      .where(eq(runTranscripts.runId, old.runId));
    expect(await t.hub.ctx.retention.pruneTranscripts()).toBeGreaterThanOrEqual(1);
    expect(await transcriptOf(old.runId)).toBeUndefined();
    expect(await transcriptOf(recent.runId)).toBeDefined();
  });
});
