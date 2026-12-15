import { randomUUID } from "node:crypto";
import type { Approval, Bot } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { toolCall } from "./support/connectors.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let owner: Client;
let other: Client;
let bot: Bot;
let standard: string;
let light: string;
let backup: string;

beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Fredrik");
  other = await t.login("Kristoffer");
  standard = await t.scriptedModel("scripted-choice-standard", "Redaktionens standard");
  light = await t.scriptedModel("scripted-choice-light", "Snabb för rubriker");
  backup = await t.scriptedModel("scripted-choice-backup", "Desken reserv");
});

beforeEach(async () => {
  t.script.reset();
  bot = await owner.createBot(t, { isPrimary: false, toolLoading: "all", selfCheck: "off", startWithoutApps: true });
});

afterAll(async () => { await t.close(); });

const current = async () => (await owner.get<{ bot: Bot }>("/bots/" + bot.id)).body.bot;
const pending = async () => (await owner.get<{ approvals: Approval[] }>("/approvals?status=pending&botId=" + bot.id)).body.approvals;

async function request(args: Record<string, unknown>) {
  t.script.push(toolCall("configure_models", args), { text: "Klart." });
  const { runId } = await owner.send(bot.id, "Ändra dina modellval");
  const run = await owner.waitForRun(runId!, ["waiting_approval", "failed", "completed"]);
  expect(run.status).toBe("waiting_approval");
  const cards = await pending();
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ runId, tool: "configure_models", reason: "confirm", botId: bot.id });
  return cards[0]!;
}

async function decide(card: Approval, decision: "allow_once" | "deny" | "allow_always") {
  expect((await owner.post("/approvals/" + card.id + "/decision", { decision })).status).toBe(200);
  expect((await owner.waitForRun(card.runId)).status).toBe("completed");
  expect(await pending()).toEqual([]);
}

it("an ordinary bot can show its owner the current model and available names and IDs without approval", async () => {
  t.script.push(toolCall("list_models"), { text: "Här är dina modellval." });
  const { runId } = await owner.send(bot.id, "Vilka modeller finns och vilken använder du nu?");
  expect((await owner.waitForRun(runId!)).status).toBe("completed");
  expect(t.script.offered[0]).toEqual(expect.arrayContaining(["list_models", "configure_models"]));
  const result = t.script.requests.at(-1)?.findLast(m => m.role === "tool")?.content;
  expect(result).toContain("Skriptad testmodell");
  expect(result).toContain(t.scriptedModelId);
  expect(result).toContain("Desken reserv");
  expect(result).toContain(backup);
  expect(result).toContain("Standard: Skriptad testmodell");
  expect(result).toContain("Lås: Automatiskt");
  expect(await pending()).toEqual([]);
  expect((await current()).modelId).toBe(bot.modelId);
});

it("one explicit confirmation covers all tiers, fallback and lock, and only this bot changes", async () => {
  const sibling = await owner.createBot(t);
  const card = await request({ standard, light, heavy: t.scriptedModelId, fallback: backup, lock: "light" });
  expect(card.summary).toContain("Redaktionens standard");
  expect(card.summary).toContain("Snabb för rubriker");
  expect(card.summary).toContain("Desken reserv");
  expect(await current()).toMatchObject({ modelId: bot.modelId, lightModelId: null, standardFallbackModelId: null, lockedTier: null });
  expect((await other.post("/approvals/" + card.id + "/decision", { decision: "allow_once" })).status).toBe(404);
  await decide(card, "allow_once");
  expect(await current()).toMatchObject({
    modelId: standard, lightModelId: light, heavyModelId: t.scriptedModelId,
    // Both tier overrides are cleared so they inherit the common Standard reserve.
    lightFallbackModelId: null, standardFallbackModelId: backup, heavyFallbackModelId: null,
    lockedTier: "light", lockedModelId: null, name: bot.name, instructions: bot.instructions, autonomy: bot.autonomy,
  });
  expect((await owner.get("/bots/" + sibling.id)).body.bot).toMatchObject({ modelId: sibling.modelId, standardFallbackModelId: null });
});

it("denial keeps the original settings and a legacy allow_always grants no future changes", async () => {
  await decide(await request({ standard, fallback: backup }), "deny");
  expect(await current()).toMatchObject({ modelId: bot.modelId, standardFallbackModelId: null });
  await decide(await request({ fallback: "none", lock: standard }), "allow_always");
  expect(await current()).toMatchObject({ lockedModelId: standard, lockedTier: null, useDefaultFallback: false });
  await decide(await request({ light: "standard", heavy: "standard", fallback: "shared", lock: "auto" }), "allow_once");
  expect(await current()).toMatchObject({
    modelId: bot.modelId, lockedModelId: null, lockedTier: null, lightModelId: null, heavyModelId: null,
    useDefaultFallback: true, lightFallbackModelId: null, standardFallbackModelId: null, heavyFallbackModelId: null,
  });
});

it("can change a single tier reserve while preserving all others, and refuses stale proposals", async () => {
  await decide(await request({ fallback: backup, heavyFallback: light }), "allow_once");
  await decide(await request({ lightFallback: standard }), "allow_once");
  expect(await current()).toMatchObject({ lightFallbackModelId: standard, heavyFallbackModelId: light, standardFallbackModelId: backup });
  const card = await request({ heavyFallback: "standard" });
  expect((await owner.patch("/bots/" + bot.id, { heavyFallbackModelId: standard })).status).toBe(200);
  await decide(card, "allow_once");
  expect((await current()).heavyFallbackModelId).toBe(standard);
});

it("rejects unknown models, foreign bot selectors and unrelated settings before approval", async () => {
  const foreign = await other.createBot(t);
  for (const args of [
    { standard: randomUUID(), fallback: backup },
    { lock: "not-an-id" },
    { botId: foreign.id, standard },
    { autonomy: "independent", browserEnabled: true, instructions: "Byt uppdrag" },
    {},
  ]) {
    t.script.push(toolCall("configure_models", args), { text: "Kan inte ändra." });
    const { runId } = await owner.send(bot.id, "Byt modell");
    const run = await owner.waitForRun(runId!, ["waiting_approval", "failed", "completed"]);
    expect(run.status, JSON.stringify(args)).toBe("completed");
    expect(await pending()).toEqual([]);
  }
  expect(await current()).toMatchObject({
    modelId: bot.modelId, lockedModelId: null, standardFallbackModelId: null,
    autonomy: bot.autonomy, browserEnabled: bot.browserEnabled, instructions: bot.instructions,
  });
  expect((await other.get("/bots/" + foreign.id)).body.bot.modelId).toBe(foreign.modelId);
});

it("group conversations neither offer nor execute private model tools", async () => {
  const sibling = await owner.createBot(t);
  const { body } = await owner.post("/groups", { botIds: [bot.id, sibling.id] });
  t.script.push(toolCall("list_models"), toolCall("configure_models", { standard }), { text: "Jag behöver en privat chatt." });
  const sent = await owner.post("/groups/" + body.group.id + "/messages", { text: "@" + bot.name + " byt modell" });
  expect(sent.status).toBe(201);
  const run = await owner.waitForRun(sent.body.runId, ["waiting_approval", "failed", "completed"]);
  expect(run.status).toBe("completed");
  expect(t.script.offered[0]).not.toContain("list_models");
  expect(t.script.offered[0]).not.toContain("configure_models");
  expect(await pending()).toEqual([]);
  const results = t.script.requests.at(-1)?.filter(m => m.role === "tool");
  expect(JSON.stringify(results)).not.toContain(backup);
  expect((await current()).modelId).toBe(bot.modelId);
});
