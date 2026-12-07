import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ModelSchema, RunSchema } from "@redaktionen/shared";
import { costOf } from "../src/engine/tiers.js";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.js";
import type { ModelRequest } from "../src/providers/types.js";
import { startFakeOpenAI } from "./support/fake-openai.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Speed: reasoning effort per model, cached tokens from every provider, and the run's timings. */

let fake: Awaited<ReturnType<typeof startFakeOpenAI>>;
let t: TestHub;
let martin: Client;

beforeAll(async () => {
  fake = await startFakeOpenAI();
  t = await startHub();
  martin = await t.login("Martin");
});
afterAll(async () => {
  await t.close();
  await fake.close();
});
beforeEach(() => t.script.reset());

const req = (model: string, extra: Partial<ModelRequest> = {}): ModelRequest => ({
  model,
  messages: [{ role: "user", content: "Hej" }],
  tools: [],
  signal: new AbortController().signal,
  onDelta: () => undefined,
  ...extra,
});
const provider = () => new OpenAICompatibleProvider({ baseUrl: fake.baseUrl, apiKey: "good-key" });

describe("the provider: reasoning_effort, cached tokens and time to first chunk", () => {
  it("sends reasoning_effort only when the model has the setting", async () => {
    await provider().streamTurn(req("fake-plain"));
    expect(fake.requests.at(-1)!.body).not.toHaveProperty("reasoning_effort");
    await provider().streamTurn(req("fake-plain", { reasoningEffort: "low" }));
    expect(fake.requests.at(-1)!.body.reasoning_effort).toBe("low");
  });

  it("a model that refuses the field (HTTP 400) is asked once more without it", async () => {
    const before = fake.requests.length;
    const turn = await provider().streamTurn(req("fake-no-effort", { reasoningEffort: "high" }));
    expect(turn.text).toBe("Utan tänkande.");
    const sent = fake.requests.slice(before).map((r) => r.body);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.reasoning_effort).toBe("high");
    expect(sent[1]).not.toHaveProperty("reasoning_effort");
    // Without the setting a 400 is not retried (nothing to drop): one request, as before.
    const n = fake.requests.length;
    expect((await provider().streamTurn(req("fake-no-effort"))).text).toBe("Utan tänkande.");
    expect(fake.requests.length).toBe(n + 1);
  });

  it("reads cached tokens from any OpenAI-compatible provider; the cost is unchanged without a cached price", async () => {
    const turn = await provider().streamTurn(req("fake-openrouter"));
    expect(turn.usage).toEqual({ inputTokens: 1000, outputTokens: 10, cachedInputTokens: 800 });
    const model = { inputPricePerMTok: 3, outputPricePerMTok: 15, cachedInputPricePerMTok: null } as Parameters<typeof costOf>[0];
    expect(costOf(model, turn.usage!)).toBeCloseTo(costOf(model, { inputTokens: 1000, outputTokens: 10 }), 12);
  });

  it("reports the time to the first chunk, also for a turn with only tool calls", async () => {
    const tools = await provider().streamTurn(req("fake-fragmented"));
    expect(tools.text).toBe("");
    expect(tools.toolCalls).toHaveLength(1);
    expect(tools.ttftMs).toEqual(expect.any(Number));
    expect(tools.ttftMs!).toBeGreaterThanOrEqual(0);
    const text = await provider().streamTurn(req("fake-plain"));
    expect(text.ttftMs).toEqual(expect.any(Number));
  });
});

describe("the model's API takes and returns reasoningEffort", () => {
  it("create, change, reset; the engine sends the setting of the model it calls", async () => {
    const prov = await martin.post("/admin/providers", { name: `Tänk ${Date.now()}`, baseUrl: fake.baseUrl, apiKey: "good-key" });
    expect(prov.status).toBe(201);
    const created = await martin.post("/admin/models", { providerId: prov.body.provider.id, name: "fake-plain", reasoningEffort: "minimal" });
    expect(created.status).toBe(201);
    expect(ModelSchema.parse(created.body.model).reasoningEffort).toBe("minimal");
    expect(ModelSchema.parse((await martin.post("/admin/models", { providerId: prov.body.provider.id, name: "fake-nousage" })).body.model).reasoningEffort).toBeNull();
    expect((await martin.patch(`/admin/models/${t.scriptedModelId}`, { reasoningEffort: "fort" })).status).toBe(400);
    const set = await martin.patch(`/admin/models/${t.scriptedModelId}`, { reasoningEffort: "low" });
    expect(set.status).toBe(200);
    expect(ModelSchema.parse(set.body.model).reasoningEffort).toBe("low");
    const listed = (await martin.get("/admin/models")).body.models.find((m: { id: string }) => m.id === t.scriptedModelId);
    expect(listed.reasoningEffort).toBe("low");
    try {
      const bot = await martin.createBot(t, { selfCheck: "always" });
      t.script.push({ text: "Svar." }, { text: '{"ok": true}' });
      const { runId } = await martin.send(bot.id, "Hej");
      await martin.waitForRun(runId!);
      // The answer and the self-check (same model) both carry the model's setting.
      expect(t.script.efforts).toEqual(["low", "low"]);
    } finally {
      const reset = await martin.patch(`/admin/models/${t.scriptedModelId}`, { reasoningEffort: null });
      expect(reset.body.model.reasoningEffort).toBeNull();
    }
    t.script.reset();
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ text: "Svar." });
    await martin.waitForRun((await martin.send(bot.id, "Hej igen")).runId!);
    expect(t.script.efforts).toEqual([undefined]);
  });
});

describe("timings: each model call of a run is measured", () => {
  it("a tool turn and an answer, then the self-check; reasonable values, shown on the run", async () => {
    const bot = await martin.createBot(t, { selfCheck: "always" });
    t.script.push(
      { toolCalls: [{ name: "get_current_time", args: {} }], delayMs: 0 },
      { chunks: ["Klockan ", "är mycket."], delayMs: 60 },
      { text: '{"ok": true}' },
    );
    const { runId } = await martin.send(bot.id, "Vad är klockan?");
    await martin.waitForRun(runId!);
    const run = RunSchema.parse((await martin.get(`/runs/${runId}`)).body.run);
    const timings = run.timings!;
    expect(timings.map((x) => [x.kind, x.toolCalls])).toEqual([
      ["model", 1],
      ["model", 0],
      ["check", 0],
    ]);
    for (const x of timings) {
      expect(x.model).toBe("Skriptad testmodell");
      expect(x.ms).toBeGreaterThanOrEqual(0);
      expect(x.tokensIn).toBe(100);
      expect(x.tokensOut).toBe(20);
      expect(Date.parse(x.at)).toBeLessThanOrEqual(Date.now());
    }
    // The answer streamed after 60 ms: its first chunk and its length are measured.
    expect(timings[1]!.ttftMs).toBeGreaterThanOrEqual(50);
    expect(timings[1]!.ms).toBeGreaterThanOrEqual(110);
    expect(timings[1]!.cachedIn).toBeNull();
    // The scripted model reports no time to first chunk for a tool-only turn.
    expect(timings[0]!.ttftMs).toBeNull();
  });
});
