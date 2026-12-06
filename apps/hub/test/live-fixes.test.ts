import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bots, models, providers } from "../src/db/schema.js";
import { DEMO_REVIEW_MODEL_NAME } from "../src/db/seed.js";
import { costOf } from "../src/engine/tiers.js";
import { isOpenRouter, OpenAICompatibleProvider } from "../src/providers/openai-compatible.js";
import type { ModelRequest } from "../src/providers/types.js";
import { updateSettings } from "../src/services/settings.js";
import { startFakeOpenAI } from "./support/fake-openai.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** M6 step C: fixes from the first live test against real models. */

let t: TestHub;
let martin: Client;

beforeAll(async () => {
  t = await startHub({ config: { contextToolTraceRuns: 3 } });
  martin = await t.login("Martin");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

type Tool = Extract<ChatMessage, { role: "tool" }>;
type Assistant = Extract<ChatMessage, { role: "assistant" }>;

async function ask(bot: { id: string }, text: string, ...steps: Parameters<TestHub["script"]["push"]>) {
  t.script.push(...steps);
  const { runId } = await martin.send(bot.id, text);
  return martin.waitForRun(runId!);
}

describe("item 1: earlier answers carry their tool trace", () => {
  it("an assistant turn with the calls, one hub stub per call (never the content), then the answer; card outcomes included", async () => {
    const bot = await martin.createBot(t);
    // 1: a read tool that runs.
    await ask(bot, "Vad är klockan?", { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Klockan är tio." });
    const timeResult = (t.script.requests.at(-1)!.find((m) => m.role === "tool") as Tool).content;
    expect(timeResult.length).toBeGreaterThan(0);
    // 2: a card the owner declines.
    t.script.push({ toolCalls: [{ name: "send_email", args: { to: "a@example.com", subject: "Hej", body: "x" } }] }, { text: "Jag skickade inget." });
    const { runId: r2 } = await martin.send(bot.id, "Mejla a@example.com");
    await martin.waitForRun(r2!, ["waiting_approval"]);
    const [card] = (await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals;
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(r2!);
    // 3: a card closed by a new message (the run continues with the new message).
    t.script.push(
      { toolCalls: [{ name: "send_email", args: { to: "b@example.com", subject: "Hej", body: "y" } }] },
      { text: "Okej, jag väntar med mejlet." },
    );
    const { runId: r3 } = await martin.send(bot.id, "Mejla b@example.com");
    await martin.waitForRun(r3!, ["waiting_approval"]);
    await martin.send(bot.id, "Vänta lite med det");
    await martin.waitForRun(r3!);
    // 4: a plain question: what does the model see?
    t.script.reset();
    await ask(bot, "Och nu?", { text: "Nu." });
    const msgs = t.script.requests[0]!;
    const sys = msgs[0]!.content as string;
    expect(sys).toMatch(/byggde på verktygsresultat som inte längre visas/);
    expect(sys).toMatch(/inte tas tillbaka utan ett konkret skäl/);

    const at = (text: string) => msgs.findIndex((m) => m.role === "user" && m.content === text);
    // Run 1: user, assistant(tool calls), stub, assistant(answer).
    const i1 = at("Vad är klockan?");
    const a1 = msgs[i1 + 1] as Assistant;
    expect(a1.role).toBe("assistant");
    expect(a1.toolCalls?.map((c) => c.name)).toEqual(["get_current_time"]);
    const s1 = msgs[i1 + 2] as Tool;
    expect(s1).toMatchObject({ role: "tool", toolCallId: a1.toolCalls![0]!.id });
    expect(s1.content).toMatch(/get_current_time/);
    expect(s1.content).toMatch(/lyckades/);
    expect(s1.content).toMatch(/Resultatet visas inte längre/);
    expect(s1.content).not.toContain(timeResult);
    expect(msgs[i1 + 3]).toMatchObject({ role: "assistant", content: "Klockan är tio." });
    // Run 2: the declined card.
    const i2 = at("Mejla a@example.com");
    expect((msgs[i2 + 1] as Assistant).toolCalls?.map((c) => c.name)).toEqual(["send_email"]);
    expect((msgs[i2 + 2] as Tool).content).toMatch(/nekades av ägaren/);
    expect(msgs[i2 + 3]).toMatchObject({ role: "assistant", content: "Jag skickade inget." });
    // Run 3: the card closed without a decision; the steering message is in the same run.
    const i3 = at("Mejla b@example.com");
    expect((msgs[i3 + 1] as Assistant).toolCalls?.map((c) => c.name)).toEqual(["send_email"]);
    expect((msgs[i3 + 2] as Tool).content).toMatch(/stängdes utan beslut/);
    // Every tool message answers a call in the assistant turn right before it (provider ordering).
    msgs.forEach((m, i) => {
      if (m.role !== "tool") return;
      let j = i - 1;
      while (msgs[j]!.role === "tool") j--;
      expect((msgs[j] as Assistant).toolCalls?.some((c) => c.id === m.toolCallId)).toBe(true);
    });
    // The old trace never carries a result: no stub is longer than a line or two.
    for (const m of msgs) if (m.role === "tool") expect(m.content.length).toBeLessThan(300);
  });

  it("only the last N runs carry a trace; older ones fall back to text", async () => {
    const bot = await martin.createBot(t);
    for (let i = 1; i <= 4; i++) {
      await ask(bot, `Fråga ${i}`, { toolCalls: [{ name: "get_current_time", args: {} }] }, { text: `Svar ${i}` });
    }
    t.script.reset();
    await ask(bot, "Sista", { text: "Ok." });
    const msgs = t.script.requests[0]!;
    const traced = msgs.filter((m) => m.role === "assistant" && m.toolCalls?.length);
    expect(traced).toHaveLength(3);
    const i1 = msgs.findIndex((m) => m.role === "user" && m.content === "Fråga 1");
    expect(msgs[i1 + 1]).toMatchObject({ role: "assistant", content: "Svar 1" });
  });
});

describe("item 3: the demo reviewer never reviews a non-demo answer", () => {
  async function demoReviewerId() {
    const [m] = await t.hub.ctx.db.select().from(models).where(eq(models.name, DEMO_REVIEW_MODEL_NAME));
    return m!.id;
  }

  it("as the admin's default: not used for a real model's answer; with no other reviewer the review is not available", async () => {
    const demo = await demoReviewerId();
    await updateSettings(t.hub.ctx.db, { defaultReviewModelId: demo });
    await martin.put("/review/settings", { reviewModelId: null });
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ text: "Ett riktigt svar." });
    const res = await martin.post(`/bots/${bot.id}/messages`, { text: "Viktig fråga", important: true });
    const run = await martin.waitForRun(res.body.runId);
    expect(t.script.models).toEqual(["scripted"]);
    expect(run.review).toMatchObject({ status: "not_available", reviewerModelId: null });
    expect(run.review!.note).toMatch(/Demogranskaren granskar bara demomodellens svar/);
  });

  it("an explicit choice is refused in Swedish while a real model exists, and GET does not present it as the default", async () => {
    const demo = await demoReviewerId();
    await updateSettings(t.hub.ctx.db, { defaultReviewModelId: demo });
    const { db } = t.hub.ctx;
    const [p] = await db
      .insert(providers)
      .values({ name: "Riktig leverantör (test)", kind: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1" })
      .returning();
    const [real] = await db.insert(models).values({ providerId: p!.id, name: "gpt-test-real", displayName: "Riktig modell" }).returning();
    try {
      const put = await martin.put("/review/settings", { reviewModelId: demo });
      expect(put.status).toBe(400);
      expect(put.body.error.message).toMatch(/Demogranskaren/);
      const admin = await martin.patch("/admin/settings", { defaultReviewModelId: demo });
      expect(admin.status).toBe(400);
      const settings = (await martin.get("/review/settings")).body.settings;
      expect(settings.defaultReviewModelId).toBeNull();
      expect(settings.defaultReviewModelName).toBeNull();
      // A real model as the default is shown as usual.
      await updateSettings(db, { defaultReviewModelId: real!.id });
      expect((await martin.get("/review/settings")).body.settings.defaultReviewModelId).toBe(real!.id);
    } finally {
      await updateSettings(db, { defaultReviewModelId: demo });
      await db.delete(models).where(eq(models.id, real!.id));
      await db.delete(providers).where(eq(providers.id, p!.id));
    }
    // Without a real model the demo setup keeps working: the demo reviewer can be chosen for the demo model.
    expect((await martin.put("/review/settings", { reviewModelId: demo })).status).toBe(200);
    await martin.put("/review/settings", { reviewModelId: null });
  });
});

describe("item 4: the self-check sees what the bot saw", () => {
  it("gets the memory notes from the prompt, the skill's steps and the tools called with outcomes; the checklist does not ask for quoted sources", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await ask(
      bot,
      "Kom ihåg att jag bor i Malmö",
      { toolCalls: [{ name: "remember", args: { text: "Martin bor i Malmö", scope: "user" } }] },
      { text: "Sparat." },
    );
    await martin.patch(`/bots/${bot.id}`, { selfCheck: "always" });
    const skill = (
      await martin.post(`/bots/${bot.id}/skills`, {
        name: "Stadskoll",
        description: "När ägaren frågar om sin stad",
        steps: ["Kolla klockan", "Svara med staden och tiden"],
        requirements: ["Nämn staden"],
      })
    ).body.skill;
    t.script.reset();
    t.script.push({ toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Du bor i Malmö och klockan är tio." }, { text: '{"ok": true}' });
    const res = await martin.post(`/bots/${bot.id}/skills/${skill.id}/run`, { input: "Var bor jag och vad är klockan?" });
    const run = await martin.waitForRun(res.body.runId);
    expect(run.status).toBe("completed");
    const review = t.script.requests.find((r) =>
      r.some((m) => m.role === "user" && (m.content as string).startsWith("[Självgranskning av ett utkast]")),
    )!;
    expect(review).toBeDefined();
    const sys = review[0]!.content as string;
    const user = review[1]!.content as string;
    // The checklist: contradictions, arithmetic, missing parts – not "no quoted source".
    expect(sys).not.toMatch(/inget är påhittat/);
    expect(sys).toMatch(/motsäger/i);
    expect(sys).toMatch(/räknat fel/);
    expect(sys).toMatch(/saknas/i);
    expect(sys).toMatch(/inte .*bara för att det saknar en citerad källa/);
    // The material.
    expect(user).toContain("Martin bor i Malmö");
    expect(user).toContain("Kolla klockan");
    expect(user).toContain("Svara med staden och tiden");
    expect(user).toMatch(/get_current_time: lyckades/);
  });
});

describe("item 5: the skill's approval line only when the skill lists tools", () => {
  it("is printed with askTools and left out without", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const line = "Verktyg som färdigheten listar kräver ägarens godkännande varje gång.";
    const plain = (await martin.post(`/bots/${bot.id}/skills`, { name: "Utan verktyg", description: "x", steps: ["Svara kort"] })).body.skill;
    const asking = (
      await martin.post(`/bots/${bot.id}/skills`, { name: "Med verktyg", description: "y", steps: ["Skriv filen"], askTools: ["write_file"] })
    ).body.skill;
    t.script.push({ text: "Ok." });
    await martin.waitForRun((await martin.post(`/bots/${bot.id}/skills/${plain.id}/run`, { input: "Kör" })).body.runId);
    expect(t.script.requests[0]![0]!.content).not.toContain(line);
    t.script.reset();
    t.script.push({ text: "Ok." });
    await martin.waitForRun((await martin.post(`/bots/${bot.id}/skills/${asking.id}/run`, { input: "Kör" })).body.runId);
    expect(t.script.requests[0]![0]!.content).toContain(line);
  });
});

describe("item 6: the browser is off", () => {
  it("the prompt says so in one line, and the tool list marks browser tools as not available with the reason", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await ask(bot, "Hej", { text: "Hej." });
    const sys = t.script.requests[0]![0]!.content as string;
    expect(sys).toContain("Webbläsaren är avstängd. Ägaren kan slå på den i botens inställningar.");
    const tools = (await martin.get(`/bots/${bot.id}/tools`)).body.tools as { name: string; offered: boolean; unavailableReason: string | null }[];
    const read = tools.find((x) => x.name === "browser_read")!;
    expect(read.offered).toBe(false);
    expect(read.unavailableReason).toBe("Webbläsaren är avstängd för boten. Slå på den i botens inställningar.");
    expect(tools.find((x) => x.name === "get_current_time")!.unavailableReason).toBeNull();

    expect((await martin.patch(`/bots/${bot.id}`, { browserEnabled: true })).status).toBe(200);
    t.script.reset();
    await ask(bot, "Hej igen", { text: "Hej." });
    expect(t.script.requests[0]![0]!.content).not.toContain("Webbläsaren är avstängd");
    const on = (await martin.get(`/bots/${bot.id}/tools`)).body.tools as { name: string; unavailableReason: string | null }[];
    expect(on.find((x) => x.name === "browser_read")!.unavailableReason).toBeNull();
  });
});

describe("item 7: prompt size", () => {
  /**
   * Characters of the system prompt plus the tools JSON for a plain owner message, browser off, without the
   * parts that depend on the database (the team directory's list and saved memory notes). Measured on the
   * hub before M6 step C: 13 592.
   */
  const BEFORE = 13_592;

  it("is cut by at least 35 % for a plain owner message (browser off)", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await ask(bot, "Hej", { text: "Hej." });
    const [row] = await t.hub.ctx.db.select().from(bots).where(eq(bots.id, bot.id));
    const directory = await t.hub.ctx.exchanges.directoryText(row!);
    let sys = t.script.requests[0]![0]!.content as string;
    sys = sys.replace(directory, "");
    sys = sys
      .split("\n")
      .filter((l) => !/^- \[id: [0-9a-f-]+\] .*\(sparad .*\)$/.test(l))
      .join("\n");
    const tools = JSON.stringify(t.script.offeredSpecs[0]!);
    const total = sys.length + tools.length;
    expect(total).toBeLessThanOrEqual(Math.floor(BEFORE * 0.65));
    // Only tools that apply: no hand-over answers, no reflection or scan tools in a plain run.
    const names = t.script.offeredSpecs[0]!.map((s) => s.name);
    for (const n of ["handoff_accept", "handoff_decline", "propose_improvement", "create_suggestion"]) expect(names).not.toContain(n);
  });
});

describe("items 7c and 8: prompt caching and the provider's own cost (OpenRouter only)", () => {
  const req = (promptCache: boolean): ModelRequest => ({
    model: "fake-openrouter",
    messages: [{ role: "user", content: "Hej" }],
    tools: [],
    signal: new AbortController().signal,
    onDelta: () => undefined,
    promptCache,
  });

  it("sends cache_control and reads cost and cached tokens only for OpenRouter", async () => {
    expect(isOpenRouter("https://openrouter.ai/api/v1")).toBe(true);
    expect(isOpenRouter("https://api.openai.com/v1")).toBe(false);
    expect(isOpenRouter("https://openrouter.ai.evil.example/v1")).toBe(false);
    const fake = await startFakeOpenAI();
    try {
      const or = new OpenAICompatibleProvider({ baseUrl: fake.baseUrl, apiKey: "good-key", openRouter: true });
      const turn = await or.streamTurn(req(true));
      expect(fake.requests.at(-1)!.body.cache_control).toEqual({ type: "ephemeral" });
      expect(turn.usage).toEqual({ inputTokens: 1000, outputTokens: 10, cachedInputTokens: 800, cacheWriteTokens: 0, costUsd: 0.00123 });
      await or.streamTurn(req(false));
      expect(fake.requests.at(-1)!.body).not.toHaveProperty("cache_control");
      // Any other provider: never OpenRouter's field, and its usage.cost is not read.
      const other = new OpenAICompatibleProvider({ baseUrl: fake.baseUrl, apiKey: "good-key" });
      const plain = await other.streamTurn(req(true));
      expect(fake.requests.at(-1)!.body).not.toHaveProperty("cache_control");
      expect(plain.usage).toEqual({ inputTokens: 1000, outputTokens: 10 });
    } finally {
      await fake.close();
    }
  });

  it("the cost: the provider's figure when given, else the prices with cached tokens at the cached price", () => {
    const model = { inputPricePerMTok: 3, outputPricePerMTok: 15, cachedInputPricePerMTok: 0.3 } as Parameters<typeof costOf>[0];
    expect(costOf(model, { inputTokens: 1000, outputTokens: 10, costUsd: 0.5 })).toBe(0.5);
    expect(costOf(model, { inputTokens: 1000, outputTokens: 10, cachedInputTokens: 800 })).toBeCloseTo((200 * 3 + 800 * 0.3 + 10 * 15) / 1e6, 12);
    expect(costOf({ ...model, cachedInputPricePerMTok: null }, { inputTokens: 1000, outputTokens: 0, cachedInputTokens: 800 })).toBeCloseTo(
      0.003,
      12,
    );
  });

  it("a run records the reported cost (not estimated); the admin sets caching and the cached price per model", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({
      text: "Svar.",
      usage: { inputTokens: 1000, outputTokens: 10, costUsd: 0.0421 } as { inputTokens: number; outputTokens: number },
    });
    const run = await ask(bot, "Vad kostar det?");
    expect(run.costUsd).toBeCloseTo(0.0421, 6);
    expect(run.costEstimated).toBe(false);

    const m = await martin.patch(`/admin/models/${t.scriptedModelId}`, { promptCaching: true, cachedInputPricePerMTok: 0.1 });
    expect(m.status).toBe(200);
    expect(m.body.model).toMatchObject({ promptCaching: true, cachedInputPricePerMTok: 0.1 });
    try {
      t.script.reset();
      t.script.push({ text: "Ok." });
      await ask(bot, "Igen");
    } finally {
      await martin.patch(`/admin/models/${t.scriptedModelId}`, { promptCaching: false, cachedInputPricePerMTok: null });
    }
  });
});

describe("item 9: small things", () => {
  it("(a) propose_routine takes an optional short name (≤ 40), shown on the card and used for the routine", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(
      { toolCalls: [{ name: "propose_routine", args: { text: "varje fredag 15:00: sammanställ veckans annonsintäkter", name: "Fredagsintäkter" } }] },
      { text: "Föreslaget." },
    );
    const { runId } = await martin.send(bot.id, "Föreslå en rutin");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [card] = (await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals;
    expect(card.summary.split("\n")[0]).toBe("Ny rutin: Fredagsintäkter");
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    await martin.waitForRun(runId!);
    const routines = (await martin.get(`/bots/${bot.id}/routines`)).body.routines as { name: string }[];
    expect(routines.map((r) => r.name)).toContain("Fredagsintäkter");
    // Too long: refused by the schema, nothing proposed.
    t.script.reset();
    t.script.push({ toolCalls: [{ name: "propose_routine", args: { text: "varje dag kl 8: läs", name: "x".repeat(41) } }] }, { text: "Ok." });
    const r2 = await ask(bot, "En till");
    const calls = (await martin.get(`/runs/${r2.id}`)).body.toolCalls;
    expect(calls[0].outcome).toBe("error");
  });

  it("(b) Kör nu on a routine gives a manual run", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const res = await martin.post(`/bots/${bot.id}/routines`, {
      name: "Koll",
      task: "Kolla läget",
      schedule: { kind: "weekly", days: [5], times: ["15:00"] },
    });
    expect(res.status).toBe(201);
    t.script.push({ text: "Läget är bra." });
    const now = await martin.post(`/routines/${res.body.routine.id}/run`);
    expect(now.status).toBe(202);
    let runId: string | null = null;
    for (let i = 0; i < 100 && !runId; i++) {
      runId = (await martin.get(`/routines/${res.body.routine.id}/runs`)).body.runs[0]?.runId ?? null;
      if (!runId) await new Promise((r) => setTimeout(r, 40));
    }
    const run = await martin.waitForRun(runId!);
    expect(run.manual).toBe(true);
  });
});
