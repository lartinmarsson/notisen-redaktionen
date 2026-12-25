import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { messages, runs, runTranscripts, threads } from "../src/db/schema.js";
import { insertMessageRow } from "../src/services/messages.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub, owner: Client;
beforeAll(async () => {
  t = await startHub({ config: { contextResultMs: 30 * 60_000, contextResultTokens: 10_000 } });
  owner = await t.login("Martin");
});
beforeEach(() => t.script.reset());
afterAll(() => t.close());

async function ask(id: string, text: string, answer: string, modelId = t.scriptedModelId) {
  t.script.push({ text: answer });
  const res = await owner.post("/bots/" + id + "/messages", { text, modelId });
  expect(res.status).toBe(201);
  const done = await owner.waitForRun(res.body.runId);
  expect(done.status).toBe("completed");
  await t.hub.ctx.engine.idle();
  return { id: done.id, request: t.script.requests.at(-1)! };
}
const task = "Kontrollera rubriken i artikel ABC på de tre lokala sajterna.";
const offer = "Ska jag ersätta ordet tåg med pendeltåg på den första sajten?";

it("keeps the owner's actual task and visible offer across a model change, automatic noise and a moved anchor", async () => {
  const bot = await owner.createBot(t, { selfCheck: "off" });
  const model = await t.scriptedModel("scripted-owner-reply");
  const { db } = t.hub.ctx;
  const first = await ask(bot.id, task, offer);
  expect(first.request[0]?.content).not.toContain("Knyt korta svar");
  const [delivery] = await db.insert(runs).values({ botId: bot.id, threadId: bot.threadId, trigger: "routine",
    status: "completed", endedAt: new Date() }).returning();
  const background = await insertMessageRow(db, { threadId: bot.threadId, runId: delivery!.id, senderBotId: bot.id,
    senderType: "bot", text: "Rutin 42. Ska jag öppna gårdagens andra ärende?" });
  await db.update(threads).set({ historyAnchorAt: background.createdAt }).where(eq(threads.id, bot.threadId));
  await db.update(runs).set({ tainted: true, untrustedMail: true }).where(eq(runs.id, first.id));
  await db.update(runTranscripts).set({ turns: [{ role: "assistant", content: "DOLD_UTSKRIFT" }] })
    .where(eq(runTranscripts.runId, first.id));
  const second = await ask(bot.id, "Ja, gör det.", "Första sajten är kontrollerad.", model);
  expect(t.script.models).toEqual(["scripted", "scripted-owner-reply"]);
  const prompt = JSON.stringify(second.request);
  expect(second.request[0]?.content).toContain("Knyt korta svar");
  expect(prompt).toContain(task);
  expect(prompt).toContain(offer);
  expect(prompt).not.toContain(background.text);
  expect(prompt).not.toContain("DOLD_UTSKRIFT");
  expect(second.request.filter(m => m.role === "assistant" && m.content === offer)).toHaveLength(1);
  expect(second.request.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("Ja, gör det.") });
  const [saved] = await db.select().from(runs).where(eq(runs.id, second.id));
  expect(saved?.tainted).toBe(true);
  const third = await ask(bot.id, "Gör samma på alla", "Jag kontrollerar resterande två.");
  const next = JSON.stringify(third.request);
  expect(next).toContain(task);
  expect(next).toContain(offer);
  expect(next).toContain("Första sajten är kontrollerad.");
  expect(next).not.toContain(background.text);
});

it("never reaches past the latest separate owner request, even with cached transcripts", async () => {
  const bot = await owner.createBot(t, { selfCheck: "off" });
  await ask(bot.id, task, offer);
  await ask(bot.id, "Kontrollera kvällens tidtabell.", "Vill du att jag listar kvällens avgångar?");
  const { request } = await ask(bot.id, "Kör", "Här kommer listan.");
  const prompt = JSON.stringify(request);
  expect(prompt).toContain("kvällens tidtabell");
  expect(prompt).toContain("kvällens avgångar");
  expect(prompt).not.toContain(task);
  expect(prompt).not.toContain(offer);
});

it.each(["stopped", "stale", "superseded"])("will not reuse an old proposal after a %s case", async change => {
  const bot = await owner.createBot(t, { selfCheck: "off" });
  const { db } = t.hub.ctx;
  const prior = await ask(bot.id, task, offer);
  if (change === "stopped") await db.update(runs).set({ status: "stopped" }).where(eq(runs.id, prior.id));
  if (change === "stale") await db.update(messages).set({ createdAt: new Date(Date.now() - 3_600_000) })
    .where(eq(messages.runId, prior.id));
  if (change === "superseded") await db.update(messages).set({ superseded: true }).where(eq(messages.runId, prior.id));
  const { request } = await ask(bot.id, "Ja", "Vilket uppdrag menar du?");
  expect(JSON.stringify(request)).not.toContain(task);
  expect(JSON.stringify(request)).not.toContain(offer);
});
