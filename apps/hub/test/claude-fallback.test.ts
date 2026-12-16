import { modelDisplayName, type Model } from "@redaktionen/shared";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const gpt = "gpt-5";
const sonnet = "claude-sonnet-5-5";
const haiku = "claude-haiku-4-5";
const key = "test-proxy-key";
type Request = {
  model: string;
  messages: { role: string; content: string; tool_call_id?: string }[];
  tools: { function: { name: string } }[];
};

// Exercise the real transport, registry and engine, with both vendors behind one loopback endpoint.
const proxy = Fastify();
const requests: Request[] = [];
const paths: string[] = [];
const authorizations: (string | undefined)[] = [];
const providerIds: string[] = [];
let mode: "overloaded" | "after-write" | "auth-unavailable" | "denied" | "partial" | "stream-denied" | "all-down" | "healthy";
let next429: { retryAfter?: string; error: { code?: string; message: string; model?: string } } | undefined;
let t: TestHub;
let martin: Client;
let baseUrl: string;

function stream(...events: unknown[]) {
  return events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n";
}

beforeAll(async () => {
  proxy.addHook("onRequest", async req => {
    paths.push(req.url);
    authorizations.push(req.headers.authorization);
  });
  proxy.get("/v1/models", async () => ({ data: [{ id: gpt }, { id: sonnet }, { id: "unrelated-model" }] }));
  proxy.post<{ Body: Request }>("/v1/chat/completions", async (req, reply) => {
    const body = req.body;
    requests.push(body);
    const usage = { usage: { prompt_tokens: 100, completion_tokens: 10 } };
    const sse = (...events: unknown[]) => reply.type("text/event-stream").send(stream(...events));
    if (next429) {
      // Only one error. A retry or a probe of the primary will succeed and be visible in requests.
      const { retryAfter, error } = next429;
      next429 = undefined;
      mode = "healthy";
      if (retryAfter !== undefined) reply.header("Retry-After", retryAfter);
      return reply.code(429).send({ error });
    }
    if (mode === "all-down") return reply.code(503).send({ error: { message: "no auth available (upstream: server_is_overloaded)" } });
    if (mode === "healthy" || body.model === sonnet || body.model === haiku) {
      return sse({ choices: [{ delta: { content: "Klart." }, finish_reason: "stop" }] }, usage);
    }
    if (mode === "after-write" && requests.length === 1) {
      const call = {
        index: 0, id: "call_write", type: "function",
        function: { name: "write_file", arguments: JSON.stringify({ path: "notis.txt", content: "Utkast" }) },
      };
      return sse({ choices: [{ delta: { tool_calls: [call] }, finish_reason: "tool_calls" }] }, usage);
    }
    if (mode === "partial") {
      return sse({ choices: [{ delta: { content: "Påbörjat svar" } }] }, { error: { code: 503, message: "server_is_overloaded" } });
    }
    if (mode === "denied") return reply.code(401).send({ error: { message: "Invalid API key" } });
    if (mode === "stream-denied") return sse({ error: { code: 403, message: "Forbidden" } });
    const code = mode === "auth-unavailable" ? "auth_unavailable" : "server_is_overloaded";
    return reply.code(503).send({ error: { code, message: "temporarily unavailable" } });
  });
  baseUrl = (await proxy.listen({ host: "127.0.0.1", port: 0 })) + "/v1";
  t = await startHub();
  martin = await t.login("Martin");
});
beforeEach(() => {
  mode = "overloaded";
  next429 = undefined;
  requests.length = paths.length = authorizations.length = 0;
});
afterEach(async () => {
  await setDefault(null);
  for (const id of providerIds.splice(0)) await martin.del("/admin/providers/" + id);
});
afterAll(async () => {
  await t?.close();
  await proxy.close();
});

async function setDefault(id: string | null) {
  const res = await martin.patch("/admin/settings", { defaultFallbackModelId: id });
  expect(res.status).toBe(200);
  expect(res.body.settings.defaultFallbackModelId).toBe(id);
}

async function provider(name = "CLIProxy", apiKey = key): Promise<string> {
  const res = await martin.post("/admin/providers", { name, apiKey, baseUrl });
  expect(res.status).toBe(201);
  providerIds.push(res.body.provider.id);
  return res.body.provider.id;
}

async function add(providerId: string, name: string, enabled = true): Promise<string> {
  const res = await martin.post("/admin/models", {
    providerId, name, enabled, displayName: name === gpt ? "Primär GPT" : name,
    inputPricePerMTok: name === gpt ? 1 : 3, outputPricePerMTok: name === gpt ? 2 : 4,
  });
  expect(res.status).toBe(201);
  return res.body.model.id;
}

async function run(modelId: string, settings: Record<string, unknown> = {}, lockMessage = false) {
  const bot = await martin.createBot(t, { modelId, ...settings });
  const result = await martin.post("/bots/" + bot.id + "/messages", {
    text: "Skriv utkastet", ...(lockMessage ? { modelId } : {}),
  });
  expect(result.status).toBe(201);
  return martin.waitForRun(result.body.runId);
}

async function cooldowns() {
  const res = await martin.get<{ cooldowns: { modelId: string; until: string }[] }>("/admin/model-cooldowns");
  expect(res.status).toBe(200);
  return res.body.cooldowns;
}

async function startCooldown() {
  const id = await provider();
  const primary = await add(id, gpt);
  const backup = await add(id, sonnet);
  await setDefault(backup);
  next429 = { retryAfter: "120", error: { code: "model_cooldown", message: "Try again later" } };
  const started = Date.now();
  const switched = { status: "completed", modelId: backup, fallbackFromModelName: "Primär GPT" };
  expect(await run(primary)).toMatchObject(switched);
  expect(requests.map(r => r.model)).toEqual([gpt, sonnet]);
  return { id, primary, switched, started };
}

it("immediately switches on a CLIProxy model cooldown and skips only that provider's affected model on new runs", async () => {
  const { id, primary, switched, started } = await startCooldown();
  const pause = (await cooldowns()).find(row => row.modelId === primary)!;
  expect(pause).toBeDefined();
  const until = Date.parse(pause.until);
  expect(pause).toEqual({ modelId: primary, until: new Date(until).toISOString() });
  expect(until).toBeGreaterThanOrEqual(started + 120_000);
  expect(until).toBeLessThanOrEqual(Date.now() + 120_000);
  expect((await (await t.login("Fredrik")).get("/admin/model-cooldowns")).status).toBe(403);
  expect(await run(primary)).toMatchObject(switched);
  expect(requests.map(r => r.model)).toEqual([gpt, sonnet, sonnet]);

  const sibling = await add(id, "gpt-5-codex");
  expect(await run(sibling)).toMatchObject({ status: "completed", modelId: sibling, fallbackFromModelName: null });
  const otherId = await provider("CLIProxyAPI", "other-key");
  const other = await add(otherId, gpt);
  await setDefault(await add(otherId, sonnet));
  expect(await run(other)).toMatchObject({ status: "completed", modelId: other, fallbackFromModelName: null });
  expect(requests.map(r => r.model)).toEqual([gpt, sonnet, sonnet, "gpt-5-codex", gpt]);
  expect(authorizations.at(-1)).toBe("Bearer other-key");
  expect((await cooldowns()).filter(row => [primary, sibling, other].includes(row.modelId))).toEqual([pause]);
});

it.each(["bot", "message", "opt-out", "no-reserve"] as const)("probes the primary during a cooldown when fallback is unavailable (%s) and clears the pause on success", async scenario => {
  const { primary } = await startCooldown();
  expect(await cooldowns()).toContainEqual(expect.objectContaining({ modelId: primary }));
  if (scenario === "no-reserve") await setDefault(null);
  const settings = scenario === "bot" ? { lockedModelId: primary } : scenario === "opt-out" ? { useDefaultFallback: false } : {};
  const result = await run(primary, settings, scenario === "message");
  expect(result).toMatchObject({ status: "completed", modelId: primary, fallbackFromModelName: null });
  expect(requests.map(r => r.model)).toEqual([gpt, sonnet, gpt]);
  expect((await cooldowns()).some(row => row.modelId === primary)).toBe(false);
});

it.each([
  { reason: "ordinary rate limit", response: { retryAfter: "1", error: { code: "rate_limit_exceeded", message: "Busy" } } },
  { reason: "message only", response: { retryAfter: "1", error: { message: "model_cooldown" } } },
  { reason: "different model", response: { retryAfter: "1", error: { code: "model_cooldown", model: "gpt-5-codex", message: "Busy" } } },
  { reason: "missing Retry-After", response: { error: { code: "model_cooldown", message: "Busy" } } },
  { reason: "zero Retry-After", response: { retryAfter: "0", error: { code: "model_cooldown", message: "Busy" } } },
])("retries GPT normally on HTTP 429 without confirmed cooldown ($reason)", async ({ response }) => {
  const id = await provider();
  const primary = await add(id, gpt);
  await setDefault(await add(id, sonnet));
  next429 = response;
  expect(await run(primary)).toMatchObject({ status: "completed", modelId: primary, fallbackFromModelName: null });
  expect(requests.map(r => r.model)).toEqual([gpt, gpt]);
  expect((await cooldowns()).some(row => row.modelId === primary)).toBe(false);
});

it("switches immediately on 503 after a write and keeps the original tool result, key and per-model costs", async () => {
  mode = "after-write";
  const id = await provider();
  const primary = await add(id, gpt);
  await add(id, haiku);
  const backup = await add(id, sonnet);
  await setDefault(backup);
  const result = await run(primary);
  expect(result).toMatchObject({
    status: "completed", modelId: backup, fallbackFromModelName: "Primär GPT", steps: 2, tokensIn: 200, tokensOut: 20,
  });
  expect(result.costUsd).toBeCloseTo((100 + 20 + 300 + 40) / 1e6, 9);
  expect(requests.map(r => r.model)).toEqual([gpt, gpt, sonnet]);
  expect(authorizations).toEqual(Array(3).fill("Bearer " + key));
  const retry = requests[2]!;
  expect(retry.messages).toEqual(requests[1]!.messages);
  expect(retry.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "call_write", content: expect.stringContaining("write_file") });
  expect(retry.tools.map(tool => tool.function.name)).toContain("write_file");
  const detail = await martin.get("/runs/" + result.id);
  expect(detail.body.toolCalls).toEqual([expect.objectContaining({ tool: "write_file", outcome: "ok" })]);
});

it("one admin choice after scoped sync covers existing and new bots, without importing anything during a chat", async () => {
  mode = "auth-unavailable";
  const id = await provider("CLIProxy");
  const primary = await add(id, "gpt-5-codex");
  const old = await martin.createBot(t, { modelId: primary });
  expect(old.useDefaultFallback).toBe(true);
  expect((await martin.post("/admin/providers/" + id + "/sync-models?family=claude")).status).toBe(200);
  const catalog = await martin.get<{ models: Model[] }>("/admin/models");
  const local = catalog.body.models.filter(m => m.providerId === id);
  expect(local.map(m => m.name).sort()).toEqual([sonnet, "gpt-5-codex"]);
  const backup = local.find(m => m.name === sonnet)!;
  expect(modelDisplayName(backup)).toBe("Claude Sonnet 5.5");
  await setDefault(backup.id);
  const before = await martin.send(old.id, "Test");
  expect(await martin.waitForRun(before.runId!)).toMatchObject({ status: "completed", modelId: backup.id, fallbackFromModelName: "gpt-5-codex" });
  const { messages } = (await martin.get("/bots/" + old.id + "/messages")).body;
  expect(messages.some((m: { senderType: string }) => m.senderType === "system")).toBe(false);
  expect(await run(primary, { lockedTier: "light" })).toMatchObject({ status: "completed", modelId: backup.id });
  expect(paths).toEqual(["/v1/models", ...Array(4).fill("/v1/chat/completions")]);
  expect(authorizations).toEqual(Array(5).fill("Bearer " + key));
  expect(requests.map(r => r.model)).toEqual(["gpt-5-codex", sonnet, "gpt-5-codex", sonnet]);
  await setDefault(null);
  expect(await martin.waitForRun((await martin.send(old.id, "Igen")).runId!)).toMatchObject({ status: "failed", modelId: primary });
});

it("respects the explicitly selected reserve even when Sonnet is available", async () => {
  const id = await provider();
  const primary = await add(id, gpt);
  await setDefault(await add(id, sonnet));
  const chosen = await add(id, haiku);
  expect(await run(primary, { standardFallbackModelId: chosen })).toMatchObject({ status: "completed", modelId: chosen });
  expect(requests.map(r => r.model)).not.toContain(sonnet);
});

it("uses GPT for Claude on cooldown and keeps Claude as the reserve for existing GPT bots", async () => {
  const id = await provider();
  const primary = await add(id, sonnet);
  const backup = await add(id, gpt);
  const old = await martin.createBot(t, { modelId: backup });
  const before = (await martin.get("/admin/settings")).body.settings.defaultModelId;
  try {
    expect((await martin.patch("/admin/settings", { defaultModelId: primary, defaultFallbackModelId: backup })).status).toBe(200);
    expect(await martin.waitForRun((await martin.send(old.id, "Skriv utkastet")).runId!))
      .toMatchObject({ status: "completed", modelId: primary, fallbackFromModelName: "Primär GPT" });
    expect(requests.map(r => r.model)).toEqual([gpt, sonnet]);
    next429 = { retryAfter: "120", error: { code: "model_cooldown", message: "Try again later" } };
    const switched = { status: "completed", modelId: backup, fallbackFromModelName: sonnet };
    expect(await run(primary)).toMatchObject(switched);
    expect(await run(primary)).toMatchObject(switched);
    expect(requests.map(r => r.model)).toEqual([gpt, sonnet, sonnet, gpt, gpt]);
    expect(authorizations.every(value => value === "Bearer " + key)).toBe(true);
    expect(await run(primary, { useDefaultFallback: false })).toMatchObject({ modelId: primary, fallbackFromModelName: null });
  } finally {
    await martin.patch("/admin/settings", { defaultModelId: before });
  }
});

it("rejects a mismatched GPT vendor, image model and unrelated provider", async () => {
  const id = await provider();
  const wrongVendor = await add(id, gpt);
  expect((await martin.patch("/admin/models/" + wrongVendor, { vendor: "Anthropic" })).status).toBe(200);
  for (const candidate of [wrongVendor, await add(id, "gpt-image-2"), await add(await provider("Other"), gpt)]) {
    expect((await martin.patch("/admin/settings", { defaultFallbackModelId: candidate })).status).toBe(400);
  }
});

it("never overrides a disabled model or borrows a different provider's key at the same address", async () => {
  const id = await provider("CLIProxy");
  const primary = await add(id, gpt);
  const disabled = await add(id, sonnet, false);
  expect((await martin.patch("/admin/settings", { defaultFallbackModelId: disabled })).status).toBe(400);
  await setDefault(await add(id, "gpt-5-codex"));
  expect(await run(primary)).toMatchObject({ status: "failed", modelId: primary, fallbackFromModelName: null });
  const other = await add(await provider("CLIProxyAPI", "another-test-key"), sonnet);
  expect((await (await t.login("Fredrik")).patch("/admin/settings", { defaultFallbackModelId: other })).status).toBe(403);
  await setDefault(other);
  expect(await run(primary)).toMatchObject({ status: "failed", modelId: primary, fallbackFromModelName: null });
  expect(requests.every(r => r.model === gpt)).toBe(true);
  expect(authorizations.every(value => value === "Bearer " + key)).toBe(true);
});

it("updates an existing bot's opt-out and never bounces back to GPT when both pools are down", async () => {
  const id = await provider();
  const primary = await add(id, gpt);
  const backup = await add(id, sonnet);
  await setDefault(backup);
  const bot = await martin.createBot(t, { modelId: primary });
  const opt = (useDefaultFallback: boolean) => martin.patch("/bots/" + bot.id, { useDefaultFallback });
  expect((await opt(false)).body.bot.useDefaultFallback).toBe(false);
  expect(await martin.waitForRun((await martin.send(bot.id, "Test")).runId!)).toMatchObject({ status: "failed", modelId: primary });
  expect(requests.map(r => r.model)).toEqual([gpt, gpt]);
  mode = "all-down";
  expect((await opt(true)).body.bot.useDefaultFallback).toBe(true);
  expect(await martin.waitForRun((await martin.send(bot.id, "Igen")).runId!)).toMatchObject({ status: "failed", modelId: backup });
  expect(requests.map(r => r.model)).toEqual([gpt, gpt, gpt, sonnet, sonnet]);
});

it.each(["bot", "message", "denied", "stream-denied", "partial", "disabled", "opt-out"] as const)("honours locks, authorization, partial answers and disabled fallback (%s)", async scenario => {
  const id = await provider();
  const primary = await add(id, gpt);
  const backup = await add(id, sonnet);
  await setDefault(backup);
  if (scenario === "disabled") expect((await martin.patch("/admin/models/" + backup, { enabled: false })).status).toBe(200);
  if (scenario === "denied" || scenario === "stream-denied" || scenario === "partial") mode = scenario;
  const settings = scenario === "bot" ? { lockedModelId: primary } : scenario === "opt-out" ? { useDefaultFallback: false } : {};
  const result = await run(primary, settings, scenario === "message");
  expect(result).toMatchObject({ status: "failed", modelId: primary, fallbackFromModelName: null });
  expect(requests.every(r => r.model === gpt)).toBe(true);
  if (mode === "denied" || mode === "stream-denied" || mode === "partial") expect(requests).toHaveLength(1);
  else expect(requests).toHaveLength(2);
});
