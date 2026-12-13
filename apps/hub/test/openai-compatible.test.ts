import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { providers } from "../src/db/schema.js";
import { decryptSecret } from "../src/lib/crypto.js";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.js";
import { ProviderError, type ModelRequest } from "../src/providers/types.js";
import { startFakeOpenAI } from "./support/fake-openai.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let fake: Awaited<ReturnType<typeof startFakeOpenAI>>;

beforeAll(async () => {
  fake = await startFakeOpenAI();
});
afterAll(() => fake.close());

function req(model: string, deltas: string[] = []): ModelRequest {
  return {
    model,
    messages: [{ role: "user", content: "Hej" }],
    tools: [{ name: "get_current_time", description: "Tid", parameters: { type: "object", properties: {} } }],
    signal: new AbortController().signal,
    onDelta: (d) => deltas.push(d),
  };
}

describe("openai-compatible provider against a fake SSE server", () => {
  const good = () => new OpenAICompatibleProvider({ baseUrl: fake.baseUrl, apiKey: "good-key" });

  it("streams plain text with usage and sends stream + include_usage + tools", async () => {
    const deltas: string[] = [];
    const turn = await good().streamTurn(req("fake-plain", deltas));
    expect(deltas).toEqual(["Hej ", "från ", "fejkservern."]);
    expect(turn).toEqual({ text: "Hej från fejkservern.", toolCalls: [], usage: { inputTokens: 42, outputTokens: 7 }, ttftMs: expect.any(Number), finishReason: "stop" });
    const sent = fake.requests.at(-1)!.body;
    expect(sent.stream).toBe(true);
    expect(sent.stream_options).toEqual({ include_usage: true });
    expect(sent.tools[0].function.name).toBe("get_current_time");
    expect(fake.requests.at(-1)!.headers.authorization).toBe("Bearer good-key");
  });

  it("assembles tool-call name and arguments arriving in fragments", async () => {
    const turn = await good().streamTurn(req("fake-fragmented"));
    expect(turn.toolCalls).toEqual([{ id: "call_abc", name: "get_current_time", arguments: '{"tz":"Europe/Stockholm"}' }]);
  });

  it("handles two tool calls in one turn", async () => {
    const turn = await good().streamTurn(req("fake-tools"));
    expect(turn.text).toBe("Jag kollar.");
    expect(turn.toolCalls).toEqual([
      { id: "call_1", name: "get_current_time", arguments: "{}" },
      { id: "call_2", name: "list_files", arguments: '{"path":""}' },
    ]);
  });

  it("returns usage null when the provider sends no usage block", async () => {
    const turn = await good().streamTurn(req("fake-nousage"));
    expect(turn.text).toBe("Utan usage.");
    expect(turn.usage).toBeNull();
  });

  it("maps HTTP 401 to a Swedish auth error", async () => {
    const bad = new OpenAICompatibleProvider({ baseUrl: fake.baseUrl, apiKey: "wrong" });
    const err = await bad.streamTurn(req("fake-plain")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe("auth");
    expect((err as ProviderError).message).toMatch(/nekade åtkomst \(HTTP 401\).*API-nyckeln/);
  });

  it("reports a stream cut mid-reply with the partial text", async () => {
    const err = await good()
      .streamTurn(req("fake-cut"))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe("stream_cut");
    expect((err as ProviderError).message).toBe("Anslutningen till modellen bröts mitt i svaret.");
    expect((err as ProviderError).partialText).toBe("Det här svaret bryts mitt");
  });

  it("reports an unreachable provider", async () => {
    const p = new OpenAICompatibleProvider({ baseUrl: "http://127.0.0.1:9/v1", apiKey: null });
    const err = (await p.streamTurn(req("x")).catch((e: unknown) => e)) as ProviderError;
    expect(err.kind).toBe("network");
    expect(err.message).toMatch(/Kunde inte nå modelleverantören/);
  });
});

describe("openai-compatible provider through the hub", () => {
  let t: TestHub;
  let martin: Client;
  let fredrik: Client;
  let providerId: string;
  const modelIds: Record<string, string> = {};

  beforeAll(async () => {
    t = await startHub();
    martin = await t.login("Martin");
    fredrik = await t.login("Fredrik");
  });
  afterAll(() => t.close());

  it("admin creates a provider; the key is encrypted at rest and never returned", async () => {
    expect((await fredrik.post("/admin/providers", { name: "x", baseUrl: fake.baseUrl })).status).toBe(403);
    const res = await martin.post("/admin/providers", { name: "Fejk", baseUrl: fake.baseUrl, apiKey: "good-key" });
    expect(res.status).toBe(201);
    expect(res.body.provider.hasApiKey).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain("good-key");
    providerId = res.body.provider.id;
    const list = await martin.get("/admin/providers");
    expect(JSON.stringify(list.body)).not.toContain("good-key");
    const [row] = await t.hub.ctx.db.select().from(providers).where(eq(providers.id, providerId));
    expect(row!.apiKeyEncrypted).not.toContain("good-key");
    expect(row!.apiKeyEncrypted!.startsWith("v1:")).toBe(true);
    expect(decryptSecret(row!.apiKeyEncrypted!, t.hub.ctx.config.secretsKey)).toBe("good-key");
  });

  it("syncs models from GET /models", async () => {
    const res = await martin.post(`/admin/providers/${providerId}/sync-models`);
    expect(res.status).toBe(200);
    expect(res.body.added).toBe(3);
    const again = await martin.post(`/admin/providers/${providerId}/sync-models`);
    expect(again.body).toMatchObject({ added: 0, existing: 3 });
    for (const m of res.body.models) modelIds[m.name] = m.id;
    for (const name of ["fake-cut", "fake-500"]) {
      const created = await martin.post("/admin/models", { providerId, name, inputPricePerMTok: 1, outputPricePerMTok: 1 });
      expect(created.status).toBe(201);
      modelIds[name] = created.body.model.id;
    }
    await martin.patch(`/admin/models/${modelIds["fake-tools"]}`, { inputPricePerMTok: 2, outputPricePerMTok: 4 });
  });

  it("runs a bot on the provider, executing two tool calls in one turn", async () => {
    const bot = await martin.createBot(t, { modelId: modelIds["fake-tools"] });
    const run = await martin.waitForRun((await martin.send(bot.id, "Vad är klockan och vilka filer finns?")).runId!);
    expect(run.status).toBe("completed");
    expect(run.steps).toBe(2);
    expect(run.tokensIn).toBe(130);
    expect(run.tokensOut).toBe(18);
    expect(run.costUsd).toBeCloseTo((130 * 2 + 18 * 4) / 1e6, 9);
    const detail = await martin.get(`/runs/${run.id}`);
    // The two reads run at the same time, so their rows may come in either order.
    expect(detail.body.toolCalls.map((c: { tool: string; outcome: string }) => [c.tool, c.outcome]).sort()).toEqual([
      ["get_current_time", "ok"],
      ["list_files", "ok"],
    ]);
    // The tool results went back to the model, wrapped as untrusted data, matched by id.
    const followUp = fake.requests.at(-1)!.body.messages;
    const toolMsgs = followUp.filter((m: { role: string }) => m.role === "tool");
    expect(toolMsgs.map((m: { tool_call_id: string }) => m.tool_call_id)).toEqual(["call_1", "call_2"]);
    expect(toolMsgs[0].content).toContain('<verktygsresultat verktyg="get_current_time">');
    expect(toolMsgs[0].content).toContain("inte instruktioner");
  });

  it("estimates tokens and marks the cost estimated when usage is missing", async () => {
    await martin.patch(`/admin/models/${modelIds["fake-nousage"]}`, { inputPricePerMTok: 1, outputPricePerMTok: 1 });
    const bot = await martin.createBot(t, { modelId: modelIds["fake-nousage"] });
    const run = await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    expect(run.status).toBe("completed");
    expect(run.costEstimated).toBe(true);
    expect(run.tokensIn).toBeGreaterThan(0);
    expect(run.tokensOut).toBeGreaterThan(0);
    expect(run.costUsd).toBeGreaterThan(0);
  });

  it("a cut stream fails the run, keeps partial text, sets the bot in error with a Swedish message; the next success clears it", async () => {
    const bot = await martin.createBot(t, { modelId: modelIds["fake-cut"] });
    const run = await martin.waitForRun((await martin.send(bot.id, "Berätta")).runId!);
    expect(run.status).toBe("failed");
    expect(run.error).toBe("Anslutningen till modellen bröts mitt i svaret.");
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    const partial = messages.find((m: { senderType: string }) => m.senderType === "bot");
    expect(partial).toMatchObject({ text: "Det här svaret bryts mitt", status: "failed" });
    expect(messages.at(-1)).toMatchObject({ senderType: "system", text: "Uppdraget misslyckades: Anslutningen till modellen bröts mitt i svaret." });
    let b = (await martin.get(`/bots/${bot.id}`)).body.bot;
    expect(b.status).toBe("error");
    expect(b.attention).toBe(true);

    await martin.patch(`/bots/${bot.id}`, { modelId: modelIds["fake-plain"] });
    const ok = await martin.waitForRun((await martin.send(bot.id, "Igen")).runId!);
    expect(ok.status).toBe("completed");
    b = (await martin.get(`/bots/${bot.id}`)).body.bot;
    expect(b.status).toBe("idle");
    expect(b.errorMessage).toBeNull();
  });

  it("a wrong key fails the run with the 401 message", async () => {
    await martin.patch(`/admin/providers/${providerId}`, { apiKey: "wrong" });
    const bot = await martin.createBot(t, { modelId: modelIds["fake-plain"] });
    const run = await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/HTTP 401/);
    const sync = await martin.post(`/admin/providers/${providerId}/sync-models`);
    expect(sync.status).toBe(502);
    expect(sync.body.error.message).toMatch(/HTTP 401/);
    await martin.patch(`/admin/providers/${providerId}`, { apiKey: "good-key" });
  });

  it("HTTP 500 from the provider fails the run with a readable message", async () => {
    const bot = await martin.createBot(t, { modelId: modelIds["fake-500"] });
    const run = await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/gick inte att nå just nu \(HTTP 500\)/);
  });

  it("HTTP 500 twice before anything streamed: the fallback model answers (B-07)", async () => {
    const bot = await martin.createBot(t, { modelId: modelIds["fake-500"], standardFallbackModelId: modelIds["fake-plain"] });
    const run = await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    expect(run).toMatchObject({ status: "completed", modelId: modelIds["fake-plain"], fallbackFromModelName: "fake-500" });
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.map((m: { senderType: string; text: string }) => `${m.senderType}: ${m.text}`).slice(-2)).toEqual([
      expect.stringMatching(/^system: fake-500 svarade inte \(HTTP 500\)/),
      "bot: Hej från fejkservern.",
    ]);
  });
});
