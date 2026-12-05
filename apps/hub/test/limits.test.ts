import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { events } from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let fredrik: Client;
let kristoffer: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  kristoffer = await t.login("Kristoffer");
});
afterAll(async () => {
  await martin.post("/admin/emergency-stop", { active: false });
  await t.close();
});
beforeEach(() => t.script.reset());

const lastMessage = async (c: Client, botId: string) => (await c.get(`/bots/${botId}/messages`)).body.messages.at(-1);

describe("daily budget", () => {
  it("stops the current run when the budget is reached and blocks new runs", async () => {
    const bot = await martin.createBot(t, { dailyBudgetUsd: 0.5 });
    // 1M input tokens at 1 USD/M = 1 USD, above the 0.5 USD budget.
    t.script.push(
      { toolCalls: [{ name: "get_current_time", args: {} }], usage: { inputTokens: 1_000_000, outputTokens: 0 } },
      { text: "Ska aldrig nås." },
    );
    const run = await martin.waitForRun((await martin.send(bot.id, "Gör något dyrt")).runId!);
    expect(run.status).toBe("stopped");
    expect(run.costUsd).toBeCloseTo(1, 6);
    expect(run.steps).toBe(1);
    expect(t.script.remaining).toBe(1);
    expect((await lastMessage(martin, bot.id)).text).toMatch(/Dagsbudgeten på 0,50 USD är nådd/);
    const b = (await martin.get(`/bots/${bot.id}`)).body.bot;
    expect(b.spentTodayUsd).toBeCloseTo(1, 6);

    const blocked = await martin.send(bot.id, "En till?");
    expect(blocked.runId).toBeNull();
    expect((await lastMessage(martin, bot.id)).text).toMatch(/har nått sin dagsbudget på 0,50 USD/);
    const budgetEvents = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.botId, bot.id), eq(events.type, "budget.reached")));
    expect(budgetEvents.length).toBe(2);

    // Raising the budget lets the bot work again.
    await martin.patch(`/bots/${bot.id}`, { dailyBudgetUsd: 10 });
    expect((await martin.send(bot.id, "Nu då?")).runId).not.toBeNull();
  });
});

describe("bot cap", () => {
  it("admin sets the cap; creating beyond it is refused with a Swedish message", async () => {
    expect((await fredrik.patch("/admin/settings", { botCapPerUser: 5 })).status).toBe(403);
    const count = (await kristoffer.get("/bots")).body.bots.length;
    const res = await martin.patch("/admin/settings", { botCapPerUser: count + 1 });
    expect(res.body.settings.botCapPerUser).toBe(count + 1);
    expect((await kristoffer.post("/bots", { name: "Under taket" })).status).toBe(201);
    const over = await kristoffer.post("/bots", { name: "Över taket" });
    expect(over.status).toBe(409);
    expect(over.body.error).toMatchObject({ code: "bot_limit_reached" });
    expect(over.body.error.message).toMatch(/taket/);
    await martin.patch("/admin/settings", { botCapPerUser: 1000 });
  });

  it("counts non-archived bots; unarchiving checks the cap", async () => {
    const extra = (await kristoffer.post("/bots", { name: "Arkivbot" })).body.bot;
    await kristoffer.post(`/bots/${extra.id}/archive`);
    const active = (await kristoffer.get("/bots")).body.bots.filter((b: { archived: boolean }) => !b.archived).length;
    await martin.patch("/admin/settings", { botCapPerUser: active + 1 });
    // The archived bot does not count, so one more fits …
    const fits = await kristoffer.post("/bots", { name: "Får plats" });
    expect(fits.status).toBe(201);
    // … but now the archived one cannot come back.
    const back = await kristoffer.post(`/bots/${extra.id}/unarchive`);
    expect(back.status).toBe(409);
    expect(back.body.error).toMatchObject({ code: "bot_limit_reached" });
    expect(back.body.error.message).toMatch(/Arkivbot kan inte återställas.*taket/);
    expect((await kristoffer.get(`/bots/${extra.id}`)).body.bot.archived).toBe(true);
    await kristoffer.post(`/bots/${fits.body.bot.id}/archive`);
    expect((await kristoffer.post(`/bots/${extra.id}/unarchive`)).status).toBe(200);
    await martin.patch("/admin/settings", { botCapPerUser: 1000 });
  });
});

describe("emergency stop", () => {
  it("only admins can flip it", async () => {
    expect((await fredrik.post("/admin/emergency-stop", { active: true })).status).toBe(403);
  });

  it("aborts active and parked runs, blocks new ones until cleared, and tells everyone", async () => {
    const slow = await fredrik.createBot(t);
    const parkedBot = await martin.createBot(t);
    const fredrikWs = await fredrik.ws();

    t.script.push({ toolCalls: [{ name: "send_email", args: { to: "a@example.com", subject: "s", body: "b" } }] });
    const parked = await martin.send(parkedBot.id, "Mejla");
    await martin.waitForRun(parked.runId!, ["waiting_approval"]);
    t.script.push({ chunks: ["Jobbar"], hang: true });
    const running = await fredrik.send(slow.id, "Jobba länge");
    await fredrikWs.waitFor((e) => e.type === "message.delta" && e.botId === slow.id);

    const res = await martin.post("/admin/emergency-stop", { active: true });
    expect(res.status).toBe(200);
    expect(res.body.settings.emergencyStop).toBe(true);
    expect((await fredrik.waitForRun(running.runId!)).status).toBe("stopped");
    expect((await martin.waitForRun(parked.runId!)).status).toBe("stopped");
    expect((await lastMessage(fredrik, slow.id)).text).toMatch(/^Nödstopp/);
    const [approval] = (await martin.get(`/approvals?botId=${parkedBot.id}`)).body.approvals;
    expect(approval.status).toBe("cancelled");
    await fredrikWs.waitFor((e) => e.type === "system.emergency_stop" && e.active);

    const blocked = await fredrik.send(slow.id, "Igen?");
    expect(blocked.runId).toBeNull();
    expect((await lastMessage(fredrik, slow.id)).text).toMatch(/Nödstoppet är aktiverat/);

    await martin.post("/admin/emergency-stop", { active: false });
    const ok = await fredrik.send(slow.id, "Nu?");
    expect((await fredrik.waitForRun(ok.runId!)).status).toBe("completed");
    const types = (await martin.get("/admin/events?limit=200")).body.events.map((e: { type: string }) => e.type);
    expect(types).toEqual(expect.arrayContaining(["emergency_stop.activated", "emergency_stop.cleared"]));
    fredrikWs.close();
  });
});
