import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ARGS_CUT_NOTE, COMPACT_EVERY, compactTurns, KEEP_RECENT, KEEP_RECENT_FORCED } from "../src/engine/compact.js";
import { EMPTY_ANSWER_NOTE, finalAnswer, LENGTH_NOTE } from "../src/engine/engine.js";
import { MAX_RETRY_WAIT_MS, retryWaitMs } from "../src/engine/model-retry.js";
import { reviewMessages } from "../src/engine/selfcheck.js";
import { OpenAICompatibleProvider, retryAfterMs } from "../src/providers/openai-compatible.js";
import {
  type ChatMessage,
  isContextLengthError,
  isTransientProviderError,
  type ModelRequest,
  ProviderError,
} from "../src/providers/types.js";
import { startFakeOpenAI } from "./support/fake-openai.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Robustness of the model calls: retries, idle timeout, compaction of arguments, empty and cut answers. */

describe("provider: failures that another try may fix", () => {
  let fake: Awaited<ReturnType<typeof startFakeOpenAI>>;
  beforeAll(async () => {
    fake = await startFakeOpenAI();
  });
  afterAll(() => fake.close());

  const provider = (idleTimeoutMs?: number) => new OpenAICompatibleProvider({ baseUrl: fake.baseUrl, apiKey: "good-key", idleTimeoutMs });
  const req = (model: string, extra: Partial<ModelRequest> = {}): ModelRequest => ({
    model,
    messages: [{ role: "user", content: "Hej" }],
    tools: [],
    signal: new AbortController().signal,
    onDelta: () => undefined,
    ...extra,
  });
  const fail = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as ProviderError;

  it("an error inside a stream that began with HTTP 200 is a transient stream_error with its code", async () => {
    const err = await fail(provider().streamTurn(req("fake-error-chunk")));
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind: "stream_error", status: 502 });
    expect(err.message).toMatch(/Overloaded/);
    expect(isTransientProviderError(err)).toBe(true);
    expect(isTransientProviderError(new ProviderError("stream_cut", "x"))).toBe(true);
    expect(isTransientProviderError(new ProviderError("http", "x", "", 400))).toBe(false);
  });

  it("a call that goes quiet ends after the idle timeout: before the answer (network) and between chunks (stream_cut)", async () => {
    const silent = await fail(provider(150).streamTurn(req("fake-silent")));
    expect(silent.kind).toBe("network");
    expect(silent.message).toMatch(/svarade inte/);
    const stalled = await fail(provider(150).streamTurn(req("fake-stall")));
    expect(stalled.kind).toBe("stream_cut");
    expect(stalled.partialText).toBe("");
    expect(isTransientProviderError(stalled)).toBe(true);
    // The person's own stop is still an abort.
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    expect((await fail(provider(5000).streamTurn(req("fake-silent", { signal: ac.signal })))).kind).toBe("aborted");
  });

  it("429 carries Retry-After; the finish reason is reported; a too long request is recognised and not retried without reasoning_effort", async () => {
    const busy = await fail(provider().streamTurn(req("fake-429")));
    expect(busy).toMatchObject({ kind: "http", status: 429, retryAfterMs: 2000 });
    expect(retryAfterMs("1.5")).toBe(1500);
    expect(retryAfterMs(new Date(Date.now() + 10_000).toUTCString())).toBeGreaterThan(8000);
    expect(retryAfterMs("nonsens")).toBeUndefined();

    const turn = await provider().streamTurn(req("fake-length"));
    expect(turn).toMatchObject({ text: "Ett långt svar som", finishReason: "length" });

    const before = fake.requests.length;
    const long = await fail(provider().streamTurn(req("fake-context", { reasoningEffort: "low" })));
    expect(isContextLengthError(long)).toBe(true);
    expect(fake.requests.length - before).toBe(1);
  });

  it("the wait before a retry: Retry-After (capped), else doubling for 429; the base wait otherwise", () => {
    const e429 = (ms?: number) => new ProviderError("http", "x", "", 429, ms);
    expect(retryWaitMs(e429(2000), 1, 100)).toBe(2000);
    expect(retryWaitMs(e429(600_000), 1, 100)).toBe(MAX_RETRY_WAIT_MS);
    expect([1, 2, 3].map((n) => retryWaitMs(e429(), n, 100))).toEqual([100, 200, 400]);
    expect(retryWaitMs(new ProviderError("http", "x", "", 503), 1, 100)).toBe(100);
  });
});

describe("compaction cuts the long arguments of older tool calls", () => {
  const call = (i: number, chars: number): ChatMessage[] => [
    { role: "assistant", content: null, toolCalls: [{ id: `c${i}`, name: "write_file", arguments: JSON.stringify({ path: `f${i}.txt`, content: "y".repeat(chars) }) }] },
    { role: "tool", toolCallId: `c${i}`, content: "ok" },
  ];

  it("keeps the latest calls and short arguments whole, and leaves valid JSON", () => {
    const n = 10;
    const state: { turns: ChatMessage[]; compactedAt?: number } = { turns: [{ role: "user", content: "Skriv" }] };
    for (let i = 0; i < n; i++) state.turns.push(...call(i, Math.ceil((COMPACT_EVERY * 4) / n) + 500));
    state.turns.push(...call(99, 20));
    expect(compactTurns(state)).toBe(true);
    const args = state.turns.flatMap((t) => (t.role === "assistant" ? t.toolCalls!.map((c) => c.arguments) : []));
    const parsed = args.map((a) => JSON.parse(a) as Record<string, unknown>);
    expect(parsed.filter((p) => p._hubben === ARGS_CUT_NOTE)).toHaveLength(n + 1 - KEEP_RECENT);
    expect(String(parsed[0]!.start)).toMatch(/^\{"path":"f0\.txt"/);
    expect(parsed.slice(-KEEP_RECENT).every((p) => p._hubben === undefined)).toBe(true);
    // A forced cut (the provider said the request is too long) keeps fewer, below the threshold too.
    const small: { turns: ChatMessage[] } = { turns: [...call(1, 2000), ...call(2, 2000), ...call(3, 2000), ...call(4, 10)] };
    expect(compactTurns(small)).toBe(false);
    expect(compactTurns(small, { force: true })).toBe(true);
    const cut = small.turns.flatMap((t) => (t.role === "assistant" ? t.toolCalls!.map((c) => (JSON.parse(c.arguments) as { _hubben?: string })._hubben) : []));
    expect(KEEP_RECENT_FORCED).toBe(2);
    expect(cut).toEqual([ARGS_CUT_NOTE, ARGS_CUT_NOTE, undefined, undefined]);
  });
});

describe("self-check evidence", () => {
  it("fills its budget from the newest tool results, shown in the run's order", () => {
    const turns: ChatMessage[] = [{ role: "user", content: "Uppgift" }];
    for (let i = 0; i < 10; i++) turns.push({ role: "tool", toolCallId: `c${i}`, content: `R${i}:${"z".repeat(2990)}` });
    const content = reviewMessages(turns, "Utkast").at(-1)!.content as string;
    expect(content).toContain("R9:");
    expect(content).not.toContain("R0:");
    expect(content.indexOf("R6:")).toBeLessThan(content.indexOf("R9:"));
  });
});

describe("the loop: retries, too long requests, empty and cut answers", () => {
  let t: TestHub;
  let martin: Client;
  let backup: string;

  beforeAll(async () => {
    t = await startHub();
    martin = await t.login("Martin");
    backup = await t.scriptedModel("scripted-backup-r", "Reserv R");
  });
  afterAll(() => t.close());
  beforeEach(() => t.script.reset());

  const newBot = (extra: Record<string, unknown> = {}) => martin.createBot(t, { selfCheck: "off", ...extra });
  async function run(botId: string, text: string) {
    const { runId } = await martin.send(botId, text);
    return martin.waitForRun(runId!);
  }
  const lastBotText = async (botId: string) =>
    ((await martin.get(`/bots/${botId}/messages`)).body.messages as { senderType: string; text: string }[]).filter((m) => m.senderType === "bot").at(-1)?.text;
  const cut = () => ({ error: new ProviderError("stream_cut", "Anslutningen till modellen bröts mitt i svaret.") });

  it("a cut stream or an error in it, with only tool-call deltas (nothing visible), is tried again", async () => {
    const bot = await newBot();
    t.script.push(cut(), { text: "Andra försöket." });
    expect(await run(bot.id, "Hej")).toMatchObject({ status: "completed", fallbackFromModelName: null });
    expect(await lastBotText(bot.id)).toBe("Andra försöket.");
    t.script.push({ error: new ProviderError("stream_error", "Modelleverantören rapporterade ett fel: Overloaded") }, { text: "Igen." });
    expect(await run(bot.id, "Hej igen")).toMatchObject({ status: "completed" });
    // Text already shown: no new try.
    t.script.push({ chunks: ["Halva "], ...cut() }, { text: "Ska inte synas." });
    expect(await run(bot.id, "Och nu")).toMatchObject({ status: "failed", error: "Anslutningen till modellen bröts mitt i svaret." });
    expect(t.script.remaining).toBe(1);
  });

  it("429 is waited out up to three times (Retry-After honoured), then the fallback takes over", async () => {
    const bot = await newBot({ standardFallbackModelId: backup });
    const busy = () => ({ error: new ProviderError("http", "HTTP 429", "", 429, 30) });
    t.script.push(busy(), busy(), busy(), { text: "Till slut." });
    expect(await run(bot.id, "Hej")).toMatchObject({ status: "completed", modelId: t.scriptedModelId, fallbackFromModelName: null });
    t.script.reset();
    t.script.push(busy(), busy(), busy(), busy(), { text: "Reserven." });
    expect(await run(bot.id, "Hej")).toMatchObject({ status: "completed", modelId: backup });
    expect(t.script.models).toEqual(["scripted", "scripted", "scripted", "scripted", "scripted-backup-r"]);
  });

  it("a request too long for the model is compacted in full and tried once more", async () => {
    const bot = await newBot();
    const big = (i: number) => ({ toolCalls: [{ name: "get_current_time", args: { pad: `${i}${"x".repeat(3000)}` } }] });
    const tooLong = () => ({
      error: new ProviderError("http", "Modelleverantören svarade med ett fel (HTTP 400). Svar: This model's maximum context length is 128000 tokens.", "", 400),
    });
    t.script.push(big(1), big(2), big(3), tooLong(), { text: "Klart." });
    expect(await run(bot.id, "Jobba")).toMatchObject({ status: "completed" });
    const calls = t.script.requests.at(-1)!.flatMap((m) => (m.role === "assistant" && m.toolCalls ? m.toolCalls : []));
    expect(calls).toHaveLength(3);
    expect(JSON.parse(calls[0]!.arguments)).toMatchObject({ _hubben: ARGS_CUT_NOTE });
    expect(calls[2]!.arguments.length).toBeGreaterThan(3000);
    // Still too long after the cut: the run fails with the provider's message.
    t.script.reset();
    t.script.push(big(4), tooLong(), tooLong());
    const failed = await run(bot.id, "Igen");
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/HTTP 400/);
  });

  it("an empty answer is asked for once; a second empty one ends the run", async () => {
    const bot = await newBot();
    t.script.push({ text: "" }, { text: "Nu svarar jag." });
    expect(await run(bot.id, "Hej")).toMatchObject({ status: "completed" });
    expect(t.script.requests.at(-1)!.at(-1)).toEqual({ role: "user", content: EMPTY_ANSWER_NOTE });
    expect(await lastBotText(bot.id)).toBe("Nu svarar jag.");
    t.script.reset();
    t.script.push({ text: "" }, { text: "  " }, { text: "Ska inte anropas." });
    expect(await run(bot.id, "Igen")).toMatchObject({ status: "completed" });
    expect(t.script.remaining).toBe(1);
  });

  it("an answer cut at the length limit is continued once", async () => {
    const bot = await newBot();
    t.script.push({ text: "Första delen", finishReason: "length" }, { text: " och resten.", finishReason: "length" }, { text: "Ska inte anropas." });
    expect(await run(bot.id, "Skriv långt")).toMatchObject({ status: "completed" });
    const last = t.script.requests.at(-1)!;
    expect(last.slice(-2)).toEqual([
      { role: "assistant", content: "Första delen" },
      { role: "user", content: LENGTH_NOTE },
    ]);
    expect(t.script.remaining).toBe(1);
    expect(await lastBotText(bot.id)).toBe(" och resten.");
  });
});

describe("finalAnswer", () => {
  it("puts the part before a length cut in front of the continuation", () => {
    const turns: ChatMessage[] = [
      { role: "user", content: "Skriv" },
      { role: "assistant", content: "Början" },
      { role: "user", content: LENGTH_NOTE },
      { role: "assistant", content: " och resten." },
    ];
    expect(finalAnswer(turns)).toBe("Början och resten.");
    expect(finalAnswer(turns.slice(0, 2))).toBe("Början");
    expect(finalAnswer([{ role: "user", content: "x" }])).toBeNull();
  });
});
