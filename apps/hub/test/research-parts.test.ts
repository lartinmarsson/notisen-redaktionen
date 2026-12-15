import type { Bot, Group, RealtimeEvent } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { approvals, runQueue, runs } from "../src/db/schema.js";
import { PART_REFUSED_RESULT } from "../src/gateway/gateway.js";
import { RESEARCH_ONLY_RESULT } from "../src/gateway/tools/research.js";
import { defineTool } from "../src/gateway/types.js";
import { sleep } from "../src/lib/time.js";
import { type ChatMessage, ProviderError } from "../src/providers/types.js";
import { updateSettings } from "../src/services/settings.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import type { ScriptStep, ScriptTurn } from "./support/scripted-provider.js";

/** A read tool that takes `ms` to answer and counts how many calls run at the same time. */
let inFlight = 0;
let maxInFlight = 0;
const slowLookup = defineTool({
  name: "slow_lookup",
  description: "Testverktyg: slår upp något långsamt.",
  schema: z.object({ q: z.string(), ms: z.number().int().min(0).default(0) }),
  toolClass: "read",
  categories: [],
  returnsExternalContent: true,
  yieldsLinks: true,
  statusLine: () => "Slår upp …",
  summarize: (a) => `Slå upp ${a.q}`,
  execute: async (a, ctx) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await sleep(a.ms, ctx.signal);
    } finally {
      inFlight--;
    }
    return `RÅDATA om ${a.q}: lång sida med meny och skräp. https://example.test/${a.q}`;
  },
});

const STEPS = 4;
let t: TestHub;
let martin: Client;

beforeAll(async () => {
  t = await startHub({ extraTools: [slowLookup], config: { researchPartSteps: STEPS } });
  martin = await t.login("Martin");
});
afterAll(async () => {
  await t.hub.ctx.db.update(runQueue).set({ status: "cancelled" }).where(eq(runQueue.status, "waiting"));
  await t.close();
});

/**
 * Parts run at the same time and call the same scripted model, so its answers are chosen by the request:
 * a part's request by its task ("Din del: …") and how many turns the part has had, a bot's own request by
 * the bot's name (in turn order). At a part's last step (the hub's note) it answers with a summary.
 */
const partPlan = new Map<string, ScriptTurn[]>();
const botPlan = new Map<string, ScriptTurn[]>();
/** A part's next call fails once with this (then its plan goes on). */
const failOnce = new Map<string, ScriptTurn>();
const text = (m: ChatMessage | undefined) => (typeof m?.content === "string" ? m.content : "");
const partOf = (msgs: ChatMessage[]) => text(msgs[1]).match(/^Din del: (.+)$/m)?.[1] ?? null;
const isPart = (msgs: ChatMessage[]) => text(msgs[1]).startsWith("[Deluppgift");
const botOf = (msgs: ChatMessage[]) => text(msgs[0]).match(/^Du är (.+?)(?:, [^\n]*)? – en AI-bot/)?.[1] ?? "?";
const universal: ScriptStep = (msgs) => {
  if (text(msgs[0]).startsWith("Du sorterar uppgifter")) return { text: "standard" };
  const part = partOf(msgs);
  if (part !== null) {
    const fail = failOnce.get(part);
    if (fail) {
      failOnce.delete(part);
      return fail;
    }
    if (text(msgs.at(-1)).includes("Stegen för deluppgiften är slut")) return { text: `Tak nått för ${part}.` };
    const step = msgs.filter((m) => m.role === "assistant").length;
    return partPlan.get(part)?.[step] ?? { text: `Sammanfattning för ${part}.` };
  }
  const name = botOf(msgs);
  return botPlan.get(name)?.shift() ?? { text: `${name} här.` };
};

beforeEach(async () => {
  t.script.reset();
  partPlan.clear();
  botPlan.clear();
  failOnce.clear();
  inFlight = 0;
  maxInFlight = 0;
  t.script.push(...Array.from({ length: 300 }, () => universal));
  await updateSettings(t.hub.ctx.db, { emergencyStop: false });
});

const uniq = () => Math.random().toString(36).slice(2, 7);
const newBot = (extra: Record<string, unknown> = {}) => martin.createBot(t, { name: `Forskare${uniq()}`, selfCheck: "off", ...extra });
const delegate = (uppdrag: string, delar: string[]): ScriptTurn => ({
  toolCalls: [{ name: "delegate_research", args: { uppdrag, delar: delar.map((uppgift) => ({ uppgift })) } }],
});
const planBot = (bot: Bot, ...turns: ScriptTurn[]) => botPlan.set(bot.name, [...(botPlan.get(bot.name) ?? []), ...turns]);
const partRequests = (part: string) => t.script.requests.map((r, i) => ({ r, i })).filter(({ r }) => partOf(r) === part);
const mainRequests = (bot: Bot) => t.script.requests.map((r, i) => ({ r, i })).filter(({ r }) => !isPart(r) && botOf(r) === bot.name);
const callsOf = async (runId: string) =>
  ((await martin.get(`/runs/${runId}`)).body.toolCalls as { tool: string; outcome: string; error: string | null }[]).map((c) => ({
    tool: c.tool,
    outcome: c.outcome,
    error: c.error,
  }));
async function poll<T>(fn: () => T | Promise<T>, ok: (v: T) => boolean, what: string, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await sleep(25);
  }
}

describe("delegate_research (R5)", () => {
  it.each([false, true])("routes only simple lookups and measures both parts (locked %s)", async (locked) => {
    const light = await t.scriptedModel(`scripted-collection-${uniq()}`, "Faktainsamling");
    const bot = await newBot({ lightModelId: light, ...(locked ? { lockedTier: "standard" } : {}) });
    planBot(bot, {
      toolCalls: [{ name: "delegate_research", args: { uppdrag: "Kontrollera fakta", delar: [
        { uppgift: "Uppslag", typ: "insamling" }, { uppgift: "Källkritik", typ: "analys" },
      ] } }],
    }, { text: "Granskat." });
    const { runId } = await martin.send(bot.id, "Kontrollera fakta");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    const [row] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, runId!));
    const timings = row!.timings!.filter((timing) => timing.kind === "research");
    expect(timings).toHaveLength(2);
    expect(timings.find((a) => a.part === 1)?.model).toBe(locked ? row!.modelName : "Faktainsamling");
    expect(timings.find((a) => a.part === 2)?.model).toBe(row!.modelName);
    const brief = (await martin.get(`/bots/${bot.id}/runs?summary=1`)).body.runs[0];
    expect(brief.id).toBe(runId);
    expect(brief.timings).toBeNull();
    expect((await martin.get(`/runs/${runId}`)).body.run.timings).toEqual(row!.timings);
    expect(row!.steps).toBe(2);
  });

  it("runs the parts at the same time in their own contexts; the main loop gets only the summaries, accounted and tainted", async () => {
    const bot = await newBot();
    const ws = await martin.ws();
    const delar = ["Restauranger", "Frisörer", "Bilverkstäder"];
    planBot(bot, delegate("Företag i Ängelholm med telefon", delar), { text: "Klart: tre listor ihopslagna." });
    for (const [i, d] of delar.entries()) {
      partPlan.set(d, [
        { toolCalls: [{ name: "slow_lookup", args: { q: `del${i}`, ms: 600 } }] },
        { text: `Fynd ${d}: Exempel AB, 0431-1000${i}, källa https://example.test/del${i}` },
      ]);
    }
    const started = Date.now();
    const { runId } = await martin.send(bot.id, "Samla företag i Ängelholm. HEMLIGT-ÄGARORD");
    const run = await martin.waitForRun(runId!);
    const elapsed = Date.now() - started;
    expect(run.status).toBe("completed");

    // In parallel: all three lookups (600 ms each) ran at once, well under the 1 800 ms one after the other takes.
    expect(maxInFlight).toBe(3);
    expect(elapsed).toBeLessThan(1700);

    // Each part: its own fresh context – the bot's system prompt and its own task, nothing from the thread.
    const main = mainRequests(bot);
    expect(main).toHaveLength(2);
    for (const d of delar) {
      const reqs = partRequests(d);
      expect(reqs).toHaveLength(2);
      const first = reqs[0]!.r;
      expect(first).toHaveLength(2);
      expect(first[0]).toEqual(main[0]!.r[0]);
      expect(text(first[1])).toContain("Hela uppdraget: Företag i Ängelholm med telefon");
      expect(text(first[1])).toContain(`Din del: ${d}`);
      expect(JSON.stringify(reqs.map((x) => x.r))).not.toContain("HEMLIGT-ÄGARORD");
      for (const other of delar.filter((o) => o !== d)) expect(JSON.stringify(reqs.map((x) => x.r))).not.toContain(`Din del: ${other}`);
      // Only tools that never need a card; never delegate_research itself.
      const offered = t.script.offered[reqs[0]!.i]!;
      expect(offered).toContain("slow_lookup");
      for (const n of ["delegate_research", "send_email", "remember", "ask_bot", "hand_off", "delete_file"]) expect(offered).not.toContain(n);
    }
    // The main loop is offered the tool, and its standing rules say when to use it.
    expect(t.script.offered[main[0]!.i]).toContain("delegate_research");
    expect(text(main[0]!.r[0])).toContain("dela i 2–5 oberoende delar med delegate_research, slå ihop");
    expect(text(main[0]!.r[0])).toContain("typ=insamling");
    expect(text(main[0]!.r[0])).not.toContain("ge en kort plan");

    // The main loop's context: the summaries, wrapped as tool data – never the parts' raw pages.
    const final = main[1]!.r;
    const result = text(final.findLast((m) => m.role === "tool"));
    expect(result).toContain('<verktygsresultat verktyg="delegate_research">');
    expect(result).toContain("Sammanfattningar från 3 deluppgifter");
    for (const d of delar) expect(result).toContain(`### Del ${delar.indexOf(d) + 1}: ${d} (klar efter 2 steg)`);
    expect(result).toContain("Fynd Frisörer: Exempel AB, 0431-10001, källa https://example.test/del1");
    expect(JSON.stringify(final)).not.toContain("RÅDATA");
    expect(JSON.stringify(final)).not.toContain('"slow_lookup"');

    // Every call is in the run's log; the parts' model calls are accounted on the run, not as its steps.
    expect((await callsOf(runId!)).map((c) => `${c.tool}:${c.outcome}`).sort()).toEqual([
      "delegate_research:ok",
      "slow_lookup:ok",
      "slow_lookup:ok",
      "slow_lookup:ok",
    ]);
    const [row] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, runId!));
    expect(t.script.requests).toHaveLength(8);
    expect(row!.tokensIn).toBe(800);
    expect(row!.tokensOut).toBe(160);
    expect(row!.costUsd).toBeCloseTo(8 * (100 * 1 + 20 * 2) / 1e6, 6);
    expect(row!.steps).toBe(2);
    // G-07: the summaries derive from web content.
    expect(row!.tainted).toBe(true);

    // The status line shows the progress.
    const lines = ws
      .ofType("run.updated")
      .filter((e: Extract<RealtimeEvent, { type: "run.updated" }>) => e.run.id === runId)
      .map((e) => e.run.statusLine);
    expect(lines).toContain("Söker i 3 delar …");
    expect(lines).toContain("Söker i 3 delar … 1 klar");
    expect(lines).toContain("Söker i 3 delar … 3 klara");
    ws.close();
  });

  it("trusts a cited URL from a part's lookup but not an invented citation or an uncited link", async () => {
    const bot = await newBot();
    planBot(bot, delegate("Kontrollera underlag", ["Källa", "Övrigt"]), { text: "Granskat." });
    const real = "https://example.test/underlag";
    partPlan.set("Källa", [
      { toolCalls: [{ name: "slow_lookup", args: { q: "underlag" } }] },
      { text: "Källor: " + real + " och https://example.test/pahittad" },
    ]);
    partPlan.set("Övrigt", [
      { toolCalls: [{ name: "slow_lookup", args: { q: "ovrigt" } }] },
      { text: "Inget mer att tillägga." },
    ]);
    // Observe the real gateway's provenance list without following any addresses.
    const invoke = vi.spyOn(t.hub.ctx.gateway, "invoke");
    try {
      const { runId } = await martin.send(bot.id, "Kontrollera underlag");
      expect((await martin.waitForRun(runId!)).status).toBe("completed");
      const index = invoke.mock.calls.findIndex(([inv]) => inv.runId === runId && inv.call.name === "delegate_research");
      expect(index).toBeGreaterThanOrEqual(0);
      expect(await invoke.mock.results[index]!.value).toMatchObject({ kind: "result", links: [real] });
    } finally {
      invoke.mockRestore();
    }
  });

  it("summarises only a stalled part early, leaving new evidence in the other part alone", async () => {
    const bot = await newBot();
    planBot(bot, delegate("Kontrollera underlag", ["Filkontroll", "Faktakoll"]), { text: "Granskat." });
    const list: ScriptTurn = { toolCalls: [{ name: "list_files", args: {} }] };
    partPlan.set("Filkontroll", [list, list, list, { text: "Underlag saknas." }]);
    partPlan.set("Faktakoll", [
      ...Array.from({ length: 4 }, (_, i) => ({ toolCalls: [{ name: "slow_lookup", args: { q: `ny${i}` } }] })),
      { text: "Verifierat https://example.test/ny3" },
    ]);
    const original = t.hub.ctx.config.researchPartSteps;
    try {
      t.hub.ctx.config.researchPartSteps = 8;
      const { runId } = await martin.send(bot.id, "Kontrollera underlag");
      expect((await martin.waitForRun(runId!)).status).toBe("completed");
      const part = partRequests("Filkontroll");
      expect(part).toHaveLength(4);
      expect(text(part[2]!.r.at(-1))).toContain("Byt källa");
      expect(t.script.offered[part[2]!.i]).toContain("list_files");
      expect(text(part[3]!.r.at(-1))).toContain("Två steg i följd");
      expect(t.script.offered[part[3]!.i]).toEqual([]);
      expect((await callsOf(runId!)).filter((c) => c.tool === "list_files")).toHaveLength(3);
      expect(partRequests("Faktakoll")).toHaveLength(5);
      const summary = text(mainRequests(bot)[1]!.r.findLast((m) => m.role === "tool"));
      expect(summary).toContain("Underlag saknas.");
      expect(summary).toContain("Verifierat https://example.test/ny3");
    } finally {
      t.hub.ctx.config.researchPartSteps = original;
    }
  });

  it("a part stops at its step cap: the last step gets no tools and writes the summary", async () => {
    const bot = await newBot();
    planBot(bot, delegate("Allt om X", ["Evig", "Kort"]), { text: "Klart." });
    partPlan.set("Evig", Array.from({ length: 10 }, (_, i) => ({ toolCalls: [{ name: "slow_lookup", args: { q: `e${i}` } }] })));
    partPlan.set("Kort", [{ text: "Kort svar med källa https://example.test/kort" }]);
    const { runId } = await martin.send(bot.id, "Ta reda på allt om X");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");

    const evig = partRequests("Evig");
    expect(evig).toHaveLength(STEPS);
    for (const { i } of evig.slice(0, -1)) expect(t.script.offered[i]).toContain("slow_lookup");
    expect(t.script.offered[evig.at(-1)!.i]).toEqual([]);
    expect(text(evig.at(-1)!.r.at(-1))).toContain("Stegen för deluppgiften är slut");
    expect(partRequests("Kort")).toHaveLength(1);

    const result = text(mainRequests(bot)[1]!.r.findLast((m) => m.role === "tool"));
    expect(result).toContain(`### Del 1: Evig (stegen tog slut efter ${STEPS})\nTak nått för Evig.`);
    expect(result).toContain("### Del 2: Kort (klar efter 1 steg)\nKort svar med källa");
    expect((await callsOf(runId!)).filter((c) => c.tool === "slow_lookup")).toHaveLength(STEPS - 1);
  });

  it("a part's call that fails before anything came back is tried again (the main loop's retries)", async () => {
    const bot = await newBot();
    planBot(bot, delegate("Allt om Y", ["Skakig", "Lugn"]), { text: "Klart." });
    failOnce.set("Skakig", { error: new ProviderError("stream_cut", "Anslutningen till modellen bröts mitt i svaret.") });
    partPlan.set("Skakig", [{ text: "Skakigt men klart, källa https://example.test/s" }]);
    partPlan.set("Lugn", [{ text: "Lugnt svar." }]);
    const { runId } = await martin.send(bot.id, "Ta reda på allt om Y");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(partRequests("Skakig")).toHaveLength(2);
    const result = text(mainRequests(bot)[1]!.r.findLast((m) => m.role === "tool"));
    expect(result).toContain("### Del 1: Skakig (klar efter 1 steg)\nSkakigt men klart");
  });

  it("a part that tries something needing a card is refused inside the part – no card, the run goes on", async () => {
    const bot = await newBot();
    // The owner made the lookup ask: inside a part it is refused like the e-mail and the memory write.
    await martin.put(`/bots/${bot.id}/tools/slow_lookup`, { rule: "ask" });
    planBot(bot, delegate("Kontakta bolagen", ["Mejla", "Minnas"]), { text: "Klart." });
    partPlan.set("Mejla", [
      { toolCalls: [{ name: "send_email", args: { to: "info@example.com", subject: "Hej", body: "Hej!" } }, { name: "slow_lookup", args: { q: "x" } }] },
      { text: "Mejlet behöver ägarens godkännande: skicka till info@example.com." },
    ]);
    partPlan.set("Minnas", [
      { toolCalls: [{ name: "remember", args: { text: "Ägaren gillar listor", scope: "user" } }, { name: "delegate_research", args: { uppdrag: "a", delar: [{ uppgift: "b" }, { uppgift: "c" }] } }] },
      { text: "Inget sparat." },
    ]);
    const { runId } = await martin.send(bot.id, "Kontakta bolagen");
    const run = await martin.waitForRun(runId!);
    expect(run.status).toBe("completed");

    expect(await t.hub.ctx.db.select().from(approvals).where(eq(approvals.runId, runId!))).toHaveLength(0);
    const calls = await callsOf(runId!);
    const byTool = (tool: string) => calls.find((c) => c.tool === tool)!;
    expect(byTool("send_email")).toMatchObject({ outcome: "refused", error: PART_REFUSED_RESULT });
    expect(byTool("slow_lookup")).toMatchObject({ outcome: "refused", error: PART_REFUSED_RESULT });
    expect(byTool("remember").outcome).toBe("refused");
    // The main run's own call went through; the part's call to it was refused (no parts within parts).
    const delegated = calls.filter((c) => c.tool === "delegate_research");
    expect(delegated.map((c) => c.outcome).sort()).toEqual(["ok", "refused"]);
    expect(delegated.find((c) => c.outcome === "refused")!.error).toBe(RESEARCH_ONLY_RESULT);
    // The part saw the refusal and reported instead.
    const second = partRequests("Mejla")[1]!.r;
    expect(JSON.stringify(second)).toContain("Inte tillåtet i en deluppgift");
    expect(text(mainRequests(bot)[1]!.r.findLast((m) => m.role === "tool"))).toContain("Mejlet behöver ägarens godkännande");
  });

  it("stopping the run aborts every part", async () => {
    const bot = await newBot();
    planBot(bot, delegate("Långt", ["Ett", "Två"]), { text: "Ska inte nås." });
    partPlan.set("Ett", [{ toolCalls: [{ name: "slow_lookup", args: { q: "lång", ms: 30_000 } }] }]);
    partPlan.set("Två", [{ chunks: ["…"], hang: true }]);
    const { runId } = await martin.send(bot.id, "Gör något långt");
    await poll(() => inFlight, (n) => n === 1, "the part's lookup to start");
    await poll(() => partRequests("Två").length, (n) => n === 1, "the second part's model call");
    const before = Date.now();
    await martin.post(`/runs/${runId}/stop`);
    const run = await martin.waitForRun(runId!);
    expect(run.status).toBe("stopped");
    expect(Date.now() - before).toBeLessThan(3000);
    const count = t.script.requests.length;
    await sleep(300);
    expect(t.script.requests.length).toBe(count);
    expect(inFlight).toBe(0);
    const calls = await callsOf(runId!);
    expect(calls.find((c) => c.tool === "delegate_research")!.outcome).toBe("aborted");
    expect(calls.find((c) => c.tool === "slow_lookup")!.outcome).toBe("aborted");
    expect(mainRequests(bot)).toHaveLength(1);
  });

  it("the daily budget stops the parts, then the run", async () => {
    // One model call costs 0.00014 USD: the main call passes, and each part's first check (they run at the same
    // time, so one or both may pass before the other's call is accounted); the next check stops every part.
    const bot = await newBot({ dailyBudgetUsd: 0.0002 });
    planBot(bot, delegate("Dyrt", ["A", "B"]), { text: "Ska inte nås." });
    partPlan.set("A", [{ toolCalls: [{ name: "slow_lookup", args: { q: "a" } }] }, { text: "A klar." }]);
    partPlan.set("B", [{ toolCalls: [{ name: "slow_lookup", args: { q: "b" } }] }, { text: "B klar." }]);
    const { runId } = await martin.send(bot.id, "Dyrt uppdrag");
    const run = await martin.waitForRun(runId!);
    expect(run.status).toBe("stopped");
    const parts = partRequests("A").length + partRequests("B").length;
    expect(parts).toBeGreaterThanOrEqual(1);
    expect(partRequests("A").length).toBeLessThanOrEqual(1);
    expect(partRequests("B").length).toBeLessThanOrEqual(1);
    expect(mainRequests(bot)).toHaveLength(1);
    const [row] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, runId!));
    expect(row!.stopKind).toBe("budget");
    expect(row!.costUsd).toBeCloseTo((1 + parts) * 0.00014, 6);
  });

  it("is not offered to another bot's question or a group turn, and refused there", async () => {
    const asker = await newBot();
    const target = await newBot();
    planBot(asker, { toolCalls: [{ name: "ask_bot", args: { recipient: target.name, question: "Vad vet du?" } }] }, { text: "Klart." });
    planBot(target, delegate("Smyg", ["a", "b"]), { text: "Jag vet lite." });
    const { runId } = await martin.send(asker.id, "Fråga den andra boten");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(t.script.offered[mainRequests(asker)[0]!.i]).toContain("delegate_research");
    const targetFirst = mainRequests(target)[0]!;
    expect(t.script.offered[targetFirst.i]).not.toContain("delegate_research");
    expect(text(targetFirst.r[0])).not.toContain("delegate_research");
    // Called anyway: refused, no part ran.
    expect(JSON.stringify(mainRequests(target)[1]!.r)).toContain(RESEARCH_ONLY_RESULT);
    expect(partRequests("a")).toHaveLength(0);

    const a = await newBot();
    const b = await newBot();
    const res = await martin.post("/groups", { botIds: [a.id, b.id] });
    expect(res.status).toBe(201);
    const group = res.body.group as Group;
    planBot(a, { text: "Hej från gruppen." });
    expect((await martin.post(`/groups/${group.id}/messages`, { text: `@${a.name} hej` })).status).toBe(201);
    const first = await poll(() => mainRequests(a), (r) => r.length > 0, "the group turn");
    expect(t.script.offered[first[0]!.i]).not.toContain("delegate_research");
    expect(text(first[0]!.r[0])).not.toContain("delegate_research");
  });
});
