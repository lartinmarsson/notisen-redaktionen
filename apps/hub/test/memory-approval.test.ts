import { randomUUID } from "node:crypto";
import { MemoryNoteSchema, MemoryResponseSchema, type Approval, type Bot } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { toolCall } from "./support/connectors.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub, owner: Client, sub: Client, bot: Bot;
beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Fredrik");
  sub = await t.login("Kristoffer");
});
beforeEach(async () => {
  t.script.reset();
  bot = await owner.createBot(t, { isPrimary: false, toolLoading: "all", selfCheck: "off", smartMemory: false });
});
afterAll(() => t.close());

async function ask(tool: string, args: Record<string, unknown>) {
  t.script.push(toolCall(tool, args), { text: "Klart." });
  const { runId } = await owner.send(bot.id, tool === "configure_models" ? "Byt modell" : "Uppdatera minnet");
  expect((await owner.waitForRun(runId!, ["waiting_approval", "failed", "completed"])).status).toBe("waiting_approval");
  const cards = (await owner.get<{ approvals: Approval[] }>(`/approvals?status=pending&botId=${bot.id}`)).body.approvals;
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ tool, runId, reason: "confirm" });
  return cards[0]!;
}

const decision = (card: Approval) => `/approvals/${card.id}/decision`;
async function allow(card: Approval, outcome: "ok" | "error", args?: Record<string, unknown>) {
  const result = await owner.post(decision(card), { decision: "allow_once", arguments: args });
  expect(result.status).toBe(200);
  expect((await owner.waitForRun(card.runId)).status).toBe("completed");
  expect((await owner.get("/runs/" + card.runId)).body.toolCalls[0].outcome).toBe(outcome);
  return result.body.approval as Approval;
}

async function move() {
  const name = "Minne " + randomUUID().slice(0, 8);
  const section = (await owner.post("/bot-sections", { name })).body.section;
  expect((await owner.patch("/bots/" + bot.id, { sectionId: section.id })).status).toBe(200);
  return section;
}
async function notes() {
  return MemoryResponseSchema.parse((await owner.get("/memory?botId=" + bot.id)).body).notes;
}

it("cannot silently replace a shared personal fact with a bot-specific rule", async () => {
  const old = MemoryNoteSchema.parse((await owner.post("/memory", { botId: bot.id, text: "Jag heter Fredrik", scope: "user" })).body.note);
  const card = await ask("remember", { text: "Bevaka RSS varje morgon", scope: "user", replaces: old.id });
  expect((await notes()).find(n => n.id === old.id)?.text).toBe(old.text);
  await owner.post(decision(card), { decision: "deny" });
  await owner.waitForRun(card.runId);
});

it("pins the owner's actual section and never saves to a section joined while waiting", async () => {
  const first = await move();
  const before = await notes(); // Owner-wide notes can exist from earlier tests.
  const card = await ask("remember", { text: "Ska bara till första sektionen", scope: "section" });
  expect(card.arguments.sectionId).toBe(first.id);
  expect(card.summary).toContain(first.name);
  const second = await move();
  expect((await owner.post(decision(card), {
    decision: "allow_once", arguments: { ...card.arguments, sectionId: second.id },
  })).status).toBe(400);
  await allow(card, "error");
  expect(await notes()).toEqual(before);
});

it("accepts only a text edit, retaining the target, section, revision and expiry", async () => {
  const section = await move();
  const before = await notes();
  const old = MemoryNoteSchema.parse((await owner.post("/memory", {
    botId: bot.id, text: "Gammal regel", scope: "section",
  })).body.note);
  const expiresAt = new Date(Date.now() + 86400_000).toISOString();
  const card = await ask("remember", { text: "Förslag", scope: "section", replaces: old.id, expiresAt });
  expect(card.arguments).toMatchObject({ expectedUpdatedAt: old.updatedAt, sectionId: section.id });
  for (const change of [{ scope: "company" }, { replaces: randomUUID() }, { expectedUpdatedAt: expiresAt }, { expiresAt: null }]) {
    expect((await owner.post(decision(card), {
      decision: "allow_once", arguments: { text: "Rättat", ...change },
    })).status).toBe(400);
  }
  const approved = await allow(card, "ok", { text: "Rättat" });
  expect(approved.editedArguments).toEqual({ ...card.arguments, text: "Rättat" });
  expect(await notes()).toEqual([...before, expect.objectContaining({ text: "Rättat", replacesId: old.id, sectionId: section.id, expiresAt })]);
});

it("never overwrites a revision edited after the proposal", async () => {
  const old = MemoryNoteSchema.parse((await owner.post("/memory", {
    botId: bot.id, scope: "company", text: "Bolagets namn",
  })).body.note);
  const card = await ask("remember", { text: "Förslag", scope: "company", replaces: old.id });
  expect(card.arguments.expectedUpdatedAt).toBe(old.updatedAt);
  expect((await owner.patch("/memory/" + old.id, { text: "Senare rättelse" })).status).toBe(200);
  await allow(card, "error");
  expect(await notes()).toContainEqual(expect.objectContaining({ id: old.id, text: "Senare rättelse" }));
});

it.each(["user", "company", "section"])("asks for shared forget (%s) and refuses stale or retargeted approvals", async scope => {
  if (scope === "section") await move();
  const note = MemoryNoteSchema.parse((await owner.post("/memory", { botId: bot.id, text: "En regel", scope })).body.note);
  await owner.put(`/bots/${bot.id}/tools/forget`, { rule: "allow" });
  const card = await ask("forget", { noteId: note.id });
  expect(card.arguments.expectedUpdatedAt).toBe(note.updatedAt);
  expect(card.summary).toContain(note.text);
  expect((await owner.post(decision(card), { decision: "allow_once", arguments: { noteId: randomUUID() } })).status).toBe(400);
  expect((await owner.patch("/memory/" + note.id, { text: "Rättad regel" })).status).toBe(200);
  await allow(card, "error");
  expect(await notes()).toContainEqual(expect.objectContaining({ id: note.id, text: "Rättad regel" }));
  await allow(await ask("forget", { noteId: note.id }), "ok");
  expect((await notes()).map(n => n.id)).not.toContain(note.id);
});

it("excludes model settings from the substitute's inbox and blocks substitute decisions and edits", async () => {
  expect((await owner.put("/substitutes", { botId: bot.id, substituteId: sub.user.id })).status).toBe(200);
  const standard = await t.scriptedModel("scripted-owner-only", "Egen modell");
  const card = await ask("configure_models", { standard });
  const inbox = (await sub.get("/substitutes/approvals")).body.items as { approval: Approval }[];
  expect(inbox.map(i => i.approval.id)).not.toContain(card.id);
  for (const request of [{ decision: "allow_once" }, { decision: "deny" }, { decision: "allow_once", arguments: { lock: "auto" } }]) {
    expect((await sub.post(decision(card), request)).status).toBe(404);
  }
  expect((await owner.post(decision(card), { decision: "allow_once", arguments: { lock: "auto" } })).status).toBe(400);
  await allow(card, "ok");
  expect((await owner.get("/bots/" + bot.id)).body.bot.modelId).toBe(standard);
});
