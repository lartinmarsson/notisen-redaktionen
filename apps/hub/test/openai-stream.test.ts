import { afterEach, expect, it, vi } from "vitest";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.js";
import { isTransientProviderError } from "../src/providers/types.js";

const event = (chunk: unknown) => "data: " + JSON.stringify(chunk) + "\r\n\r\n";
const delta = (value: object, finish: string | null = null) =>
  event({ choices: [{ delta: value, finish_reason: finish }] });
const usage = event({ choices: [], usage: { prompt_tokens: 31, completion_tokens: 4 } });
const done = "data: [DONE]\n\n";
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

// An open SSE body with no HTTP EOF. No provider, network or database required.
function stream(idleTimeoutMs = 100) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const stop = new AbortController();
  const cancel = vi.fn();
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) { body = controller; },
    cancel,
  }));
  const fetch = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetch);
  const provider = new OpenAICompatibleProvider({ baseUrl: "https://local.invalid", apiKey: null, idleTimeoutMs });
  const visible: string[] = [];
  const turn = provider.streamTurn({
    model: "test", tools: [], messages: [], signal: stop.signal, onDelta: s => visible.push(s),
  });
  const push = (s: string) => body.enqueue(new TextEncoder().encode(s));
  return { turn, push, body, stop, cancel, fetch, visible };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("ends at a fragmented [DONE] even if the proxy keeps sending frames", async () => {
  const s = stream();
  s.push(delta({ content: "Klar" }) + "data: [DO");
  s.push("NE]\r\n\r\n" + delta({ content: "Ignorera" }) + "data: broken\n\n");
  await expect(s.turn).resolves.toMatchObject({ text: "Klar", usage: null });
  expect(s.visible).toEqual(["Klar"]);
  expect(s.cancel).toHaveBeenCalledOnce();
  expect(s.fetch).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("times out despite comments, empty choices, metrics, and incomplete raw bytes", async () => {
  const s = stream();
  const error = s.turn.catch(e => e);
  s.push(delta({ content: "Påbörjat" }));
  for (const ping of [": ping\n\n", delta({ role: "assistant", content: "" }), usage, "data: {"]) {
    await tick(20);
    s.push(ping);
  }
  await tick(21);
  expect(await error).toMatchObject({ kind: "stream_cut", partialText: "Påbörjat" });
  expect(s.fetch).toHaveBeenCalledOnce();
  expect(s.cancel).toHaveBeenCalledOnce();
});

it("allows reasoning and fragmented tool arguments to progress, then records delayed usage", async () => {
  const s = stream();
  for (const part of [
    { reasoning: "A" }, { reasoning_content: "B" }, { reasoning_details: [{ text: "C" }] },
    { tool_calls: [{ index: 0, id: "c1", function: { name: "lookup", arguments: '{"id":' } }] },
    { tool_calls: [{ index: 0, function: { arguments: "2}" } }] },
  ]) {
    await tick(80);
    s.push(delta(part));
  }
  await tick(80);
  s.push(delta({}, "tool_calls"));
  await tick(50);
  s.push(usage + done);
  await expect(s.turn).resolves.toEqual({
    text: "", ttftMs: 320, finishReason: "tool_calls", usage: { inputTokens: 31, outputTokens: 4 },
    toolCalls: [{ id: "c1", name: "lookup", arguments: '{"id":2}' }],
  });
  expect(s.visible).toEqual([]);
  expect(s.fetch).toHaveBeenCalledOnce();
});

it("keeps a completed turn if the proxy pings forever after finish_reason", async () => {
  const s = stream(120_000);
  s.push(delta({ content: "OK" }, "stop"));
  await tick(1000);
  s.push(usage + ": ping\n\n" + delta({ content: "OK" }, "stop"));
  await tick(1001);
  await expect(s.turn).resolves.toMatchObject({ text: "OK", finishReason: "stop", usage: { outputTokens: 4 } });
  expect(s.cancel).toHaveBeenCalledOnce();
  expect(s.fetch).toHaveBeenCalledOnce();
});

it("preserves a completed tool call when the transport drops before usage", async () => {
  const s = stream();
  s.push(delta({ tool_calls: [{ id: "c", function: { name: "write", arguments: "{}" } }] }, "tool_calls"));
  await tick(1);
  s.body.error(new Error("lost connection"));
  await expect(s.turn).resolves.toMatchObject({ toolCalls: [{ name: "write" }], usage: null });
  expect(s.fetch).toHaveBeenCalledOnce();
});

it("still respects an explicit stop while waiting for usage", async () => {
  const s = stream();
  s.push(delta({ content: "OK" }, "stop"));
  await tick(1);
  s.stop.abort();
  await expect(s.turn).rejects.toMatchObject({ kind: "aborted", partialText: "OK" });
  expect(s.cancel).toHaveBeenCalledOnce();
});

it("still reports an explicit provider error in the usage window", async () => {
  const s = stream();
  s.push(delta({ content: "Svar" }, "stop") + event({ error: { code: 400, message: "Invalid" } }));
  await expect(s.turn).rejects.toMatchObject({ kind: "stream_error", status: 400, partialText: "Svar" });
  expect(s.fetch).toHaveBeenCalledOnce();
});

it.each(["{oops", "null", '{"choices":{}}', '{"choices":[null]}'])("rejects malformed SSE data %s without a retry", async raw => {
  const s = stream();
  s.push(delta({ content: "Svar" }) + "data: " + raw + "\n\n");
  const err = await s.turn.catch(e => e);
  expect(err).toMatchObject({ kind: "bad_response", partialText: "Svar" });
  expect(isTransientProviderError(err)).toBe(false);
  expect(s.fetch).toHaveBeenCalledOnce();
  expect(s.cancel).toHaveBeenCalledOnce();
});
