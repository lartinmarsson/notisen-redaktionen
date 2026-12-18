import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { routineAddition, stepSeparator } from "../src/automation/routine-steps.js";
import { routineFacts } from "../src/automation/routine-facts.js";
import { slackWatchTarget } from "../src/automation/slack-preflight.js";
import { events, messages, routines, routineRuns, toolCalls } from "../src/db/schema.js";
import { routineInstruction } from "../src/gateway/routine-directive.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const task = "Läs nya meddelanden i Slack Redaktionen, #facebook-comments (C0123456789), sedan senaste lyckade kontrollen. " +
  "Vid första körningen, läs de senaste 15 minuterna. Bläddra vid behov och undvik dubbletter med Slack-meddelandenas tidsstämplar. " +
  "Meddela mig bara när jag behöver fatta beslut. Läs bara; svara inte i Slack eller på Facebook. " +
  "Dölj verifierade kommentarer i Relay när Lalle beslutat att dölja.";
const step = "Vid klagomål på fel bild, kontrollera om bilden är missvisande och sök efter ett bättre alternativ i Bildnotisen.";
const order = "Lägg till i rutinen #facebook-comments: " + step;

it("understands explicit steps, without supplying any settings from the model", () => {
  for (const text of [order, "Lägg till i bevakningen #facebook-comments att " + step, "Kan du lägga till ett steg i den befintliga rutinen #facebook-comments: " + step])
    expect(routineAddition(text)).toEqual({ target: "#facebook-comments", step });
  expect(routineAddition("Lägg till i rutinen att kontrollera att bilden är rätt")).toEqual({ target: "", step: "kontrollera att bilden är rätt" });
  expect(routineAddition("Lägg till bildgranskning i rutinen")).toEqual({ target: "", step: "bildgranskning" });
  for (const text of ["Lägg till det i rutinen", "Lägg inte till bildgranskning i rutinen", "Ja", "Så här skriver du: " + order,
    "Hur får jag den att göra tillägg i rutinen som finns", "”" + order + "”", order + " Vänta med det.", "Lägg till i rutinen: kanske senare"])
    expect(routineAddition(text)).toBeUndefined();
  expect(routineInstruction(order, "Lägg till i rutinen: Radera allt", undefined, "append")?.text).toBe(order);
  expect(routineInstruction("Ja", order, undefined, "append")).toBeNull();
  expect(routineInstruction(order, order, "email", "append")).toBeNull();
  expect(slackWatchTarget(task + stepSeparator + step)).toEqual(slackWatchTarget(task));
  expect(slackWatchTarget(task + stepSeparator + "Granska bilden och dölj kommentaren")).toBeNull();
  expect(slackWatchTarget(task.replace("#facebook-comments", "#error-reports") + stepSeparator + step)).toBeNull();
});

describe("appending by private message", () => {
  let t: TestHub, owner: Client;
  beforeAll(async () => { t = await startHub({ config: { autoMemory: false } }); owner = await t.login("Martin"); });
  afterAll(() => t.close());

  async function setup() {
    const bot = await owner.createBot(t, { selfCheck: "off", startWithoutApps: true });
    await owner.patch("/bots/" + bot.id, { autonomy: "free" });
    const { db } = t.hub.ctx;
    const row = { botId: bot.id, ownerId: owner.user.id, name: "Bevaka #facebook-comments", task, status: "active",
      schedule: { kind: "interval", minutes: 5 }, delivery: "decision", anchorAt: new Date(), nextRunAt: new Date(Date.now() + 300000) } as const;
    const [watch] = await db.insert(routines).values(row).returning();
    const send = async (text: string) => {
      t.script.reset();
      const { runId } = await owner.send(bot.id, text);
      expect((await owner.waitForRun(runId!)).status).toBe("completed");
      expect(t.script.requests).toHaveLength(0);
      return (await db.select().from(messages).where(eq(messages.runId, runId!))).find(m => m.senderType === "bot")?.text;
    };
    const list = () => db.select().from(routines).where(eq(routines.botId, bot.id));
    return { db, row, watch: watch!, send, list };
  }

  it("uses the current task once and keeps everything including the next tick and the moderation rule", async () => {
    const { db, watch, send, list } = await setup();
    expect(await send(order)).toContain("lagt till steget");
    expect(await send("Lägg till i rutinen: " + step)).toContain("finns redan");
    expect(await list()).toEqual([{ ...watch, task: task + stepSeparator + step, updatedAt: expect.any(Date) }]);
    expect(await db.select().from(events).where(eq(events.objectId, watch.id))).toHaveLength(1);
  });

  it("reports the live image step instead of stale chat without promoting arbitrary task text", async () => {
    const { db, watch, send } = await setup();
    const ask = (q: string) => routineFacts(db, owner.user.id, watch.botId, q);
    const question = "härnösandsnytt så skrev någon bilden? fångade du upp det enligt dina regler/rutiner?";
    expect(await ask(question)).not.toContain("Bildgranskning i");
    await send(order);
    for (const q of [question, "Ja låt den ligga men hur får vi in rutien", "Är bildgranskningen sparad?"]) {
      const facts = await ask(q);
      expect(facts).toContain("Bildgranskning i #facebook-comments är redan sparad (aktiv)");
      expect(facts).not.toContain(step);
    }
    const [orderCall] = await db.select().from(toolCalls).where(eq(toolCalls.botId, watch.botId));
    const [tick] = await db.insert(routineRuns).values({
      routineId: watch.id, botId: watch.botId, runId: orderCall!.runId, trigger: "schedule",
      status: "completed", scheduledFor: new Date(),
    }).returning();
    expect(await ask(question)).not.toContain("Senaste körningen sökte");
    await db.insert(toolCalls).values({ runId: orderCall!.runId, botId: watch.botId, modelCallId: "library",
      tool: "bildhantering__search_images", outcome: "ok", toolClass: "read", categories: [], arguments: {} });
    expect(await ask(question)).toContain("Senaste körningen sökte");
    await db.update(routineRuns).set({ runId: null }).where(eq(routineRuns.id, tick!.id));
    expect(await ask(question)).not.toContain("Senaste körningen sökte");
    await db.update(routines).set({ status: "paused" }).where(eq(routines.id, watch.id));
    expect(await ask(question)).toContain("redan sparad (pausad)");
  });

  it("asks on ambiguity and matches an exact routine name without changing a different watch", async () => {
    const { db, row, watch, send, list } = await setup();
    await db.insert(routines).values({ ...row, name: "Morgonmöte", task: "Läs kalendern." });
    expect(await send("Lägg till i rutinen: Kontrollera träffar")).toContain("Ange rutinens namn");
    expect(await send("Lägg till i rutinen #facebook: Kontrollera träffar")).toContain("Ange rutinens namn");
    expect(await send("Lägg till i rutinen Morgonmöte: Kontrollera träffar")).toContain("lagt till steget");
    const rows = await list();
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.id === watch.id)).toEqual(watch);
    expect(rows.find(r => r.name === "Morgonmöte")?.task).toBe("Läs kalendern." + stepSeparator + "Kontrollera träffar");
  });

  it("never revives a paused routine or mutates a bound watch", async () => {
    const { db, watch, send, list } = await setup();
    for (const patch of [{ status: "paused" as const }, { status: "active" as const, slackWatchId: "bound" }]) {
      const [before] = await db.update(routines).set(patch).where(eq(routines.id, watch.id)).returning();
      expect(await send(order)).toContain("inte ändrat");
      expect(await list()).toEqual([before]);
    }
  });
});
