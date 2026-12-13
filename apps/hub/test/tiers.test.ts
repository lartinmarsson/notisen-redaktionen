import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ProviderError } from "../src/providers/types.js";
import { parseTierAnswer } from "../src/engine/tiers.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let light: string;
let heavy: string;
let backup: string;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  light = await t.scriptedModel("scripted-light", "Lätt testmodell");
  heavy = await t.scriptedModel("scripted-heavy", "Tung testmodell");
  backup = await t.scriptedModel("scripted-backup", "Reservmodell");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

const tiered = (overrides: Record<string, unknown> = {}) => martin.createBot(t, { lightModelId: light, heavyModelId: heavy, ...overrides });

async function run(botId: string, text: string, extra: Record<string, unknown> = {}) {
  const res = await martin.post(`/bots/${botId}/messages`, { text, ...extra });
  expect(res.status).toBe(201);
  return martin.waitForRun(res.body.runId);
}

describe("model tiers (B-04, B-05, B-08)", () => {
  it("a bot with one model runs on Standard without a classification call", async () => {
    const bot = await martin.createBot(t);
    expect(bot).toMatchObject({ lightModelId: null, heavyModelId: null, lockedTier: null, lockedModelId: null, selfCheck: "scheduled" });
    const r = await run(bot.id, "Hej");
    expect(r).toMatchObject({ status: "completed", tier: "standard", tierReason: "single_model", modelName: "Skriptad testmodell" });
    expect(t.script.models).toEqual(["scripted"]);
  });

  it("classifies a person's message on the Lätt model and runs on the chosen tier", async () => {
    const bot = await tiered();
    t.script.push({ text: "tung" }, { text: "Här är planen." });
    const r = await run(bot.id, "Gör en plan i fem steg för nästa kvartal och räkna på budgeten");
    expect(t.script.models).toEqual(["scripted-light", "scripted-heavy"]);
    expect(r).toMatchObject({ tier: "heavy", tierReason: "classified", modelId: heavy, modelName: "Tung testmodell" });
    expect(r.tierNote).toMatch(/planering/);
    // The classification is part of the task's cost.
    expect(r.tokensIn).toBe(200);
    // The classifier gets the message as data and no tools.
    expect(t.script.offered[0]).toEqual([]);
    expect(JSON.stringify(t.script.requests[0])).toContain("<uppgift>");

    t.script.push({ text: "Lätt." }, { text: "Hej!" });
    expect(await run(bot.id, "Hej")).toMatchObject({ tier: "light", modelId: light });
    expect(t.script.models.slice(2)).toEqual(["scripted-light", "scripted-light"]);
  });

  it("an unusable or failed classification runs on Standard", async () => {
    const bot = await tiered();
    t.script.push({ text: "Det beror på, kanske tung eller lätt." }, { text: "Svar." });
    expect(await run(bot.id, "Vad tycker du?")).toMatchObject({ tier: "standard", tierReason: "classify_failed", modelId: t.scriptedModelId });
    t.script.push({ error: new ProviderError("bad_response", "trasigt") }, { text: "Svar." });
    expect(await run(bot.id, "Och nu?")).toMatchObject({ tier: "standard", tierReason: "classify_failed" });
    expect(t.script.models).toEqual(["scripted-light", "scripted", "scripted-light", "scripted"]);
  });

  it("the demo model as Lätt is not used to classify", async () => {
    const bot = await tiered({ lightModelId: t.demoModelId });
    const r = await run(bot.id, "Hej");
    expect(r).toMatchObject({ tier: "standard", tierReason: "demo_model", modelId: t.scriptedModelId });
    expect(t.script.models).toEqual(["scripted"]);
  });

  it("a lock on the bot beats the automatic choice; a lock on the message beats the bot's", async () => {
    const bot = await tiered({ lockedTier: "light" });
    expect(await run(bot.id, "Gör en stor analys")).toMatchObject({ tier: "light", tierReason: "bot_lock", modelId: light });
    expect(await run(bot.id, "Slutgranska", { tier: "heavy" })).toMatchObject({ tier: "heavy", tierReason: "message_lock", modelId: heavy });
    expect(await run(bot.id, "Med reservmodellen", { modelId: backup })).toMatchObject({
      tier: null,
      tierReason: "message_lock",
      modelId: backup,
      modelName: "Reservmodell",
    });
    expect(t.script.models).toEqual(["scripted-light", "scripted-heavy", "scripted-backup"]);

    // A model lock replaces a tier lock (one at a time); both at once is refused.
    const patched = await martin.patch(`/bots/${bot.id}`, { lockedModelId: heavy });
    expect(patched.body.bot).toMatchObject({ lockedModelId: heavy, lockedTier: null });
    expect(await run(bot.id, "Kort")).toMatchObject({ tier: "heavy", tierReason: "bot_lock", modelId: heavy });
    expect((await martin.patch(`/bots/${bot.id}`, { lockedTier: "light", lockedModelId: light })).status).toBe(400);
    expect((await martin.post(`/bots/${bot.id}/messages`, { text: "x", tier: "light", modelId: light })).status).toBe(400);
  });

  it("a missing Lätt or Tung tier uses the Standard model", async () => {
    const bot = await martin.createBot(t, { lightModelId: light });
    expect(await run(bot.id, "Analysera", { tier: "heavy" })).toMatchObject({ tier: "heavy", modelId: t.scriptedModelId });
    t.script.push({ text: "tung" }, { text: "Ok." });
    expect(await run(bot.id, "Planera hela året")).toMatchObject({ tier: "heavy", tierReason: "classified", modelId: t.scriptedModelId });
  });

  it("parses classification answers", () => {
    expect(parseTierAnswer("Lätt")).toBe("light");
    expect(parseTierAnswer("  tung.")).toBe("heavy");
    expect(parseTierAnswer('{"tier": "standard"}')).toBe("standard");
    expect(parseTierAnswer("Jag skulle säga: tung")).toBe("heavy");
    expect(parseTierAnswer("lätt eller tung")).toBeNull();
    expect(parseTierAnswer("vet inte")).toBeNull();
  });
});

describe("fallback model (B-07)", () => {
  const down = () => ({ error: new ProviderError("http", "Modelleverantören svarade med ett fel (HTTP 503).", "", 503) });

  it("retries once, then continues on the tier's fallback with a system row", async () => {
    const bot = await martin.createBot(t, { standardFallbackModelId: backup });
    t.script.push(down(), down(), { text: "Svar från reserven." }, { text: "Nästa svar." });
    const r = await run(bot.id, "Hej");
    expect(r).toMatchObject({
      status: "completed",
      modelId: backup,
      modelName: "Reservmodell",
      fallbackFromModelName: "Skriptad testmodell",
      tier: "standard",
    });
    expect(t.script.models).toEqual(["scripted", "scripted", "scripted-backup"]);
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    const system = messages.find((m: { senderType: string }) => m.senderType === "system");
    expect(system.text).toMatch(/Skriptad testmodell svarade inte \(HTTP 503\).*reservmodellen Reservmodell/);
    expect(messages.at(-1).text).toBe("Svar från reserven.");
    // The next task starts on its tier again.
    expect(await run(bot.id, "Igen")).toMatchObject({ modelId: t.scriptedModelId, fallbackFromModelName: null });
  });

  it("a Lätt tier without its own fallback uses Standard's; 429 (after its waits) counts as not answering", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, standardFallbackModelId: backup, lockedTier: "light" });
    const busy = { error: new ProviderError("http", "HTTP 429", "", 429) };
    t.script.push(busy, busy, busy, busy, { text: "Reserv." });
    expect(await run(bot.id, "Hej")).toMatchObject({ status: "completed", modelId: backup, fallbackFromModelName: "Lätt testmodell" });
  });

  it("one retry that succeeds needs no fallback", async () => {
    const bot = await martin.createBot(t, { standardFallbackModelId: backup });
    t.script.push(down(), { text: "Andra försöket." });
    expect(await run(bot.id, "Hej")).toMatchObject({ status: "completed", modelId: t.scriptedModelId, fallbackFromModelName: null });
  });

  it("no fallback for other errors, after streaming began, or when none is set", async () => {
    const withFb = await martin.createBot(t, { standardFallbackModelId: backup });
    t.script.push({ error: new ProviderError("auth", "Nekad", "", 401) });
    expect(await run(withFb.id, "Hej")).toMatchObject({ status: "failed", fallbackFromModelName: null });
    t.script.push({ chunks: ["Halva "], error: new ProviderError("http", "HTTP 503", "", 503) });
    expect(await run(withFb.id, "Hej")).toMatchObject({ status: "failed", fallbackFromModelName: null });
    const none = await martin.createBot(t);
    t.script.push(down(), down());
    const r = await run(none.id, "Hej");
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/HTTP 503/);
    expect(t.script.models.slice(-2)).toEqual(["scripted", "scripted"]);
  });
});
