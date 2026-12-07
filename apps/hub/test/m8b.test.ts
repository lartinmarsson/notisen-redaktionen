import { randomBytes } from "node:crypto";
import { DuplicateBotResponseSchema, InstructionTemplateResponseSchema, MANDATORY_NOTIFICATION_KINDS } from "@redaktionen/shared";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { areaHints, stems } from "../src/collab/area-match.js";
import {
  boardTriggers,
  botConnectors,
  bots,
  browserSiteRules,
  connectors,
  connectorTriggers,
  events,
  memoryNotes,
  messages,
  notifications,
  routines,
  runs,
  skills,
  suggestionRules,
  toolRules,
  webhooks,
} from "../src/db/schema.js";
import { copyName } from "../src/services/duplicate.js";
import { instructionTemplate } from "../src/services/instruction-template.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * Milestone 8 step B: duplicating a bot (B-14), the instruction template (B-02), budget notifications (G-12)
 * and the area hint for a DM task outside the bot's area (S-08).
 */

let t: TestHub;
let martin: Client;
let fredrik: Client;

const uniq = () => randomBytes(4).toString("hex");

/** Every bot this file makes is made after this (files run one at a time on the shared database). */
let startedAt: Date;
/** Words and areas no other file uses, so this file's bots never match another file's posts or tasks. */
const TAG = `m8b${randomBytes(3).toString("hex")}`;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  startedAt = new Date((await t.hub.ctx.db.execute<{ now: Date }>(sql`select now() as now`)).rows[0]!.now);
});
afterAll(async () => {
  // Leave nothing that can fire in another file's hub: triggers, routines and webhooks go, then the bots.
  const { db } = t.hub.ctx;
  const mine = (await db.select({ id: bots.id }).from(bots).where(gte(bots.createdAt, startedAt))).map((b) => b.id);
  if (mine.length) {
    await db.delete(boardTriggers).where(inArray(boardTriggers.botId, mine));
    await db.delete(connectorTriggers).where(inArray(connectorTriggers.botId, mine));
    await db.delete(routines).where(inArray(routines.botId, mine));
    await db.delete(webhooks).where(inArray(webhooks.botId, mine));
    await db
      .delete(bots)
      .where(inArray(bots.id, mine))
      .catch(async () => {
        await db.update(bots).set({ archived: true, scanEnabled: false, reflectionEnabled: false }).where(inArray(bots.id, mine));
      });
  }
  await db.delete(connectors).where(sql`${connectors.slug} like 'm8b-%'`);
  await t.close();
});
beforeEach(() => t.script.reset());

/** The system prompt of the latest model request. */
const systemPrompt = () => {
  const m = t.script.requests.at(-1)![0]!;
  return typeof m.content === "string" ? m.content : JSON.stringify(m.content);
};

describe("B-14: duplicate a bot", () => {
  it("copies the set-up, never the work; routines and triggers start paused; owner only; name and cap rules", async () => {
    const source = await martin.createBot(t, {
      name: `Källa ${uniq()}`,
      label: "Ekonomiassistent",
      area: `Fakturor och budget ${TAG}`,
      instructions: "Svara alltid med en tabell.",
      dailyBudgetUsd: 3,
      selfCheck: "off",
    });
    await t.hub.ctx.db
      .update(bots)
      .set({ scanEnabled: true, browserEnabled: true, notificationKinds: { suggestion: false } })
      .where(eq(bots.id, source.id));
    const { db } = t.hub.ctx;
    const [connector] = await db
      .insert(connectors)
      .values({ slug: `m8b-${uniq()}`, name: `Post ${uniq()}`, iconInitial: "P", iconColor: "#336699", kind: "remote", authMode: "none" })
      .returning();
    await db.insert(toolRules).values({ botId: source.id, tool: "remember", rule: "ask" });
    await db.insert(botConnectors).values({ botId: source.id, connectorId: connector!.id, access: "read" });
    const [skill] = await db
      .insert(skills)
      .values({
        botId: source.id,
        ownerId: martin.user.id,
        name: "Månadsrapport",
        description: "Så gör vi rapporten",
        steps: ["Läs", "Skriv"],
        requirements: [],
        askTools: [],
      })
      .returning();
    await db.insert(routines).values({
      botId: source.id,
      ownerId: martin.user.id,
      name: "Varje måndag",
      task: "Gör rapporten",
      schedule: { kind: "weekly", days: [1], times: ["08:00"] },
      anchorAt: new Date(),
      nextRunAt: new Date(Date.now() + 86_400_000),
      delivery: "slack",
      skillId: skill!.id,
    });
    const hook = await martin.post(`/bots/${source.id}/webhooks`, { name: "Order", task: "Hantera ordern" });
    expect(hook.status).toBe(201);
    await db.insert(boardTriggers).values({
      botId: source.id,
      ownerId: martin.user.id,
      name: "Tavlan",
      task: "Läs",
      filter: { area: null, kind: null, words: [`faktura${TAG}`] },
    });
    await db.insert(connectorTriggers).values({
      botId: source.id,
      ownerId: martin.user.id,
      connectorId: connector!.id,
      kind: "mail",
      name: "Nya fakturor",
      task: "Sammanfatta",
      filter: { from: null, subject: null, words: [], folder: null, namePattern: null, hasAttachment: true },
      lastOkPollAt: new Date(),
      baselineNeeded: false,
    });
    await db.insert(suggestionRules).values({ botId: source.id, ownerId: martin.user.id, text: "Föreslå aldrig möten" });
    await db.insert(memoryNotes).values({ ownerId: martin.user.id, botId: source.id, scope: "bot", text: "Minns det här" });
    await db.insert(browserSiteRules).values({ botId: source.id, domain: "exempel.se", createdBy: martin.user.id });

    const res = await martin.post(`/bots/${source.id}/duplicate`, {});
    expect(res.status).toBe(201);
    const out = DuplicateBotResponseSchema.parse(res.body);
    expect(out.sourceBotId).toBe(source.id);
    expect(out.bot.name).toBe(`${source.name} (kopia)`);
    expect(out.copied).toEqual({
      skills: 1,
      routines: 1,
      webhooks: 1,
      boardTriggers: 1,
      connectorTriggers: 1,
      toolRules: 1,
      connectors: 1,
      suggestionRules: 1,
    });
    const copyId = out.bot.id;
    expect(copyId).not.toBe(source.id);

    const [copy] = await db.select().from(bots).where(eq(bots.id, copyId));
    expect(copy).toMatchObject({
      ownerId: martin.user.id,
      label: "Ekonomiassistent",
      area: `Fakturor och budget ${TAG}`,
      instructions: "Svara alltid med en tabell.",
      dailyBudgetUsd: 3,
      selfCheck: "off",
      browserEnabled: true,
      notificationKinds: { suggestion: false },
      modelId: t.scriptedModelId,
      scanEnabled: false,
      reflectionEnabled: false,
      paused: false,
      archived: false,
      isPrimary: false,
    });

    // Routines and triggers: copied, paused, pointing at the copied skill; the webhook has a new address and secret.
    const [skillCopy] = await db.select().from(skills).where(eq(skills.botId, copyId));
    expect(skillCopy).toMatchObject({ name: "Månadsrapport", version: 1 });
    expect(skillCopy!.id).not.toBe(skill!.id);
    const [routine] = await db.select().from(routines).where(eq(routines.botId, copyId));
    expect(routine).toMatchObject({
      status: "paused",
      pausedReason: "owner",
      nextRunAt: null,
      delivery: "thread",
      skillId: skillCopy!.id,
      slackChannelId: null,
    });
    const [srcHook] = await db.select().from(webhooks).where(eq(webhooks.botId, source.id));
    const [copyHook] = await db.select().from(webhooks).where(eq(webhooks.botId, copyId));
    expect(copyHook).toMatchObject({ name: "Order", paused: true });
    expect(copyHook!.id).not.toBe(srcHook!.id);
    expect(copyHook!.secretEnc).not.toBe(srcHook!.secretEnc);
    expect(JSON.stringify(res.body)).not.toContain(hook.body.secret);
    const [board] = await db.select().from(boardTriggers).where(eq(boardTriggers.botId, copyId));
    expect(board).toMatchObject({ name: "Tavlan", paused: true });
    const [watch] = await db.select().from(connectorTriggers).where(eq(connectorTriggers.botId, copyId));
    expect(watch).toMatchObject({
      name: "Nya fakturor",
      paused: true,
      pausedReason: "owner",
      baselineNeeded: true,
      nextPollAt: null,
      lastOkPollAt: null,
    });
    expect(watch!.filter).toMatchObject({ hasAttachment: true });
    expect(await db.select().from(toolRules).where(eq(toolRules.botId, copyId))).toEqual([
      expect.objectContaining({ tool: "remember", rule: "ask" }),
    ]);
    expect(await db.select().from(botConnectors).where(eq(botConnectors.botId, copyId))).toEqual([expect.objectContaining({ access: "read" })]);
    expect(await db.select().from(suggestionRules).where(eq(suggestionRules.botId, copyId))).toHaveLength(1);

    // Not copied: memory, browser site rules, history.
    expect(await db.select().from(memoryNotes).where(eq(memoryNotes.botId, copyId))).toHaveLength(0);
    expect(await db.select().from(browserSiteRules).where(eq(browserSiteRules.botId, copyId))).toHaveLength(0);
    const thread = (await martin.get(`/bots/${copyId}/messages`)).body.messages;
    expect(thread.map((m: { senderType: string; text: string }) => [m.senderType, m.text])).toEqual([
      ["system", `Skapad som kopia av ${source.name}. Rutiner och triggers är pausade tills du slår på dem.`],
    ]);
    const logged = await db
      .select()
      .from(events)
      .where(and(eq(events.botId, copyId), eq(events.type, "bot.duplicated")));
    expect(logged).toHaveLength(1);
    expect(logged[0]!.payload).toMatchObject({ sourceBotId: source.id, routines: 1 });
    // The original is untouched.
    expect(
      await db
        .select()
        .from(routines)
        .where(and(eq(routines.botId, source.id), eq(routines.status, "active"))),
    ).toHaveLength(1);
    expect(await db.select().from(messages).where(eq(messages.senderBotId, source.id))).toHaveLength(0);

    // A second copy gets the next free name; a given name that is taken is a 409 with a suggestion.
    const again = await martin.post(`/bots/${source.id}/duplicate`, {});
    expect(again.status).toBe(201);
    expect(again.body.bot.name).not.toBe(out.bot.name);
    const taken = await martin.post(`/bots/${source.id}/duplicate`, { name: source.name.toUpperCase() });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe("bot_name_taken");
    const named = await martin.post(`/bots/${source.id}/duplicate`, { name: `Tvilling ${uniq()}` });
    expect(named.status).toBe(201);

    // Owner only.
    expect((await fredrik.post(`/bots/${source.id}/duplicate`, {})).status).toBe(403);

    // The cap applies.
    const count = (await martin.get("/bots")).body.bots.filter((b: { archived: boolean }) => !b.archived).length;
    await martin.patch("/admin/settings", { botCapPerUser: count });
    try {
      const capped = await martin.post(`/bots/${source.id}/duplicate`, {});
      expect(capped.status).toBe(409);
      expect(capped.body.error.code).toBe("bot_limit_reached");
    } finally {
      await martin.patch("/admin/settings", { botCapPerUser: 1000 });
    }
  });

  it("copyName shortens to fit and numbers when taken", () => {
    expect(copyName("Siffra", new Set())).toBe("Siffra (kopia)");
    const long = "A".repeat(30);
    expect(copyName(long, new Set()).length).toBeLessThanOrEqual(30);
    expect(copyName("Siffra", new Set(["siffra (kopia)"]))).not.toBe("Siffra (kopia)");
  });
});

describe("B-02: instruction template", () => {
  it("a plain Swedish suggestion from area and label; the same input gives the same text; no model call", async () => {
    const q = "area=Ekonomi%20och%20fakturor&label=Ekonomiassistent&name=Siffra";
    const a = await martin.get(`/bots/instruction-template?${q}`);
    expect(a.status).toBe(200);
    const { instructions } = InstructionTemplateResponseSchema.parse(a.body);
    expect(instructions.split("\n").slice(0, 2)).toEqual(["Du är Siffra, ekonomiassistent på redaktionen.", "Ditt område: ekonomi och fakturor."]);
    expect(instructions).toContain("Så arbetar du:");
    expect(instructions).toContain("föreslå gärna en kollega");
    expect((await martin.get(`/bots/instruction-template?${q}`)).body.instructions).toBe(instructions);
    expect((await martin.get("/bots/instruction-template")).body.instructions.split("\n")[0]).toBe("Du är en bot på redaktionen.");
    // Acronyms keep their case.
    expect(instructionTemplate({ label: "IT-support" }).split("\n")[0]).toBe("Du är en bot, IT-support på redaktionen.");
    expect(t.script.requests).toHaveLength(0);
    const anon = await fetch(`${t.baseUrl}/bots/instruction-template`);
    expect(anon.status).toBe(401);
  });
});

describe("G-12: budget notifications", () => {
  const kinds = async (botId: string) =>
    (await t.hub.ctx.db.select().from(notifications).where(eq(notifications.botId, botId))).map((n) => n.kind).sort();

  it("warns once at 80 %, tells once when the budget stops work, again the next day; mandatory", async () => {
    expect(MANDATORY_NOTIFICATION_KINDS).toContain("budget_reached");
    expect(MANDATORY_NOTIFICATION_KINDS).not.toContain("budget_warning");
    const bot = await martin.createBot(t, { dailyBudgetUsd: 1, selfCheck: "off" });
    // 850 000 input tokens at 1 USD/M = 0,85 USD: past 80 %.
    t.script.push({ text: "Ett.", usage: { inputTokens: 850_000, outputTokens: 0 } });
    expect((await martin.waitForRun((await martin.send(bot.id, "Ett")).runId!)).status).toBe("completed");
    expect(await kinds(bot.id)).toEqual(["budget_warning"]);
    const [warning] = await t.hub.ctx.db.select().from(notifications).where(eq(notifications.botId, bot.id));
    expect(warning).toMatchObject({ linkType: "bot", linkId: bot.id, userId: martin.user.id });
    expect(warning!.title).toContain("80 %");

    // Still under the budget: no second warning the same day.
    t.script.push({ text: "Två.", usage: { inputTokens: 50_000, outputTokens: 0 } });
    await martin.waitForRun((await martin.send(bot.id, "Två")).runId!);
    expect(await kinds(bot.id)).toEqual(["budget_warning"]);

    // Over: the run stops, the owner is told once, a blocked new task does not tell again.
    t.script.push({ toolCalls: [{ name: "get_current_time", args: {} }], usage: { inputTokens: 200_000, outputTokens: 0 } }, { text: "Aldrig." });
    expect((await martin.waitForRun((await martin.send(bot.id, "Tre")).runId!)).status).toBe("stopped");
    expect((await martin.send(bot.id, "Fyra")).runId).toBeNull();
    expect(await kinds(bot.id)).toEqual(["budget_reached", "budget_warning"]);
    const [reached] = await t.hub.ctx.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.botId, bot.id), eq(notifications.kind, "budget_reached")));
    expect(reached).toMatchObject({ linkType: "bot", linkId: bot.id });
    expect(reached!.body).toContain("dagsbudgeten på 1,00 USD");

    // A new day (the stored day is yesterday): told again.
    await t.hub.ctx.db.update(bots).set({ budgetNotifiedOn: "2000-01-01" }).where(eq(bots.id, bot.id));
    expect((await martin.send(bot.id, "Fem")).runId).toBeNull();
    expect(await kinds(bot.id)).toEqual(["budget_reached", "budget_reached", "budget_warning"]);
    const logged = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.botId, bot.id), eq(events.type, "budget.notified")));
    expect(logged.map((e) => (e.payload as { kind: string }).kind).sort()).toEqual(["budget_reached", "budget_reached", "budget_warning"]);
  });

  it("a routine or webhook kept from running by the budget tells the owner too, once a day", async () => {
    const bot = await martin.createBot(t, { dailyBudgetUsd: 0.1, selfCheck: "off" });
    // Spend past the budget without the engine telling (as if it was told yesterday and the day turned).
    t.script.push({ text: "Dyrt.", usage: { inputTokens: 500_000, outputTokens: 0 } });
    await martin.waitForRun((await martin.send(bot.id, "Dyrt")).runId!);
    await t.hub.ctx.db.delete(notifications).where(eq(notifications.botId, bot.id));
    await t.hub.ctx.db.update(bots).set({ budgetNotifiedOn: null }).where(eq(bots.id, bot.id));

    const routine = await martin.post(`/bots/${bot.id}/routines`, {
      name: "Morgon",
      task: "Gör det",
      schedule: { kind: "weekly", days: [1], times: ["08:00"] },
    });
    expect(routine.status).toBe(201);
    const ran = await martin.post(`/routines/${routine.body.routine.id}/run`, {});
    expect(ran.body.run).toMatchObject({ status: "skipped", skipReason: "budget" });
    expect(await kinds(bot.id)).toEqual(["budget_reached"]);

    const hook = await martin.post(`/bots/${bot.id}/webhooks`, { name: "In", task: "Ta emot" });
    const event = await martin.post(`/webhooks/${hook.body.webhook.id}/test`, {});
    expect(event.body.event).toMatchObject({ status: "skipped", skipReason: "budget" });
    expect(await kinds(bot.id)).toEqual(["budget_reached"]);
    const [n] = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.botId, bot.id), eq(events.type, "budget.notified")));
    expect(n!.payload).toMatchObject({ kind: "budget_reached", blocked: "routine" });
  });

  it("a bot without a daily budget is never warned", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ text: "Dyrt.", usage: { inputTokens: 5_000_000, outputTokens: 0 } });
    await martin.waitForRun((await martin.send(bot.id, "Dyrt")).runId!);
    expect(await kinds(bot.id)).toEqual([]);
  });
});

describe("S-08: a DM task outside the bot's area", () => {
  it("pure: stems, scores and the 'much better' rule", () => {
    expect([...stems("Kan du skriva om Zebrafiske och xylofonmusik i helgen?")].sort()).toEqual(["helge", "skriv", "xylof", "zebra"]);
    const me = { id: "a", ownerId: "o", area: "Ekonomi och fakturor", label: null };
    const cands = [
      { id: "b", name: "Bära", label: null, area: "Zebrafiske och xylofonmusik", ownerId: "o", ownerName: "Martin" },
      { id: "c", name: "Cesar", label: null, area: "Zebrafiske, xylofonmusik och yakuller", ownerId: "p", ownerName: "Fredrik" },
      { id: "d", name: "Dora", label: null, area: "Zebrafiske", ownerId: "p", ownerName: "Fredrik" },
      { id: "e", name: "Eko", label: null, area: null, ownerId: "o", ownerName: "Martin" },
    ];
    expect(areaHints(me, "Skriv om zebrafiske, xylofonmusik och yakuller", cands).map((h) => [h.id, h.score, h.own])).toEqual([
      ["c", 3, false],
      ["b", 2, true],
    ]);
    // In its own area, or only one word in common: nothing.
    expect(areaHints(me, "Hur ser fakturor och ekonomi ut för zebrafiske?", cands)).toEqual([]);
    expect(areaHints(me, "Något om zebrafiske", cands)).toEqual([]);
    // A bot without an area is never outside it.
    expect(areaHints({ ...me, area: null }, "Skriv om zebrafiske och xylofonmusik", cands)).toEqual([]);
  });

  it("the hub adds the top matching bots to the DM prompt only on a clear mismatch; never a hand-off", async () => {
    const mine = await martin.createBot(t, { name: `Ekonom ${uniq()}`, area: `Ekonomi, fakturor och budget ${TAG}`, selfCheck: "off" });
    const sport = await martin.createBot(t, { name: `Zebra ${uniq()}`, label: "Fiskeexpert", area: "Zebrafiske och xylofonmusik", selfCheck: "off" });
    const theirs = await fredrik.createBot(t, { name: `Yak ${uniq()}`, area: "Zebrafiske, xylofonmusik och yakuller", selfCheck: "off" });

    t.script.push({ text: "Det ligger utanför mitt område." });
    await martin.waitForRun((await martin.send(mine.id, "Berätta om zebrafiske, xylofonmusik och yakuller")).runId!);
    const prompt = systemPrompt();
    expect(prompt).toContain("Uppgiften verkar ligga utanför ditt område.");
    const hint = prompt.slice(prompt.indexOf("Uppgiften verkar ligga utanför ditt område."));
    expect(hint).toContain(`- ${theirs.name} – Fredriks bot [id: ${theirs.id}]`);
    expect(hint).toContain(`- ${sport.name} (Fiskeexpert) – Martins egen bot [id: ${sport.id}]`);
    expect(hint.indexOf(theirs.name)).toBeLessThan(hint.indexOf(sport.name));
    expect(hint).toContain("lämna inte över");
    // The standing rule is there either way.
    expect(prompt).toContain("Ligger en uppgift i din ägares DM tydligt utanför ditt område");
    // Only a suggestion: no exchange or hand-off was started.
    expect(await t.hub.ctx.db.select().from(runs).where(eq(runs.botId, sport.id))).toHaveLength(0);
    expect(await t.hub.ctx.db.select().from(runs).where(eq(runs.botId, theirs.id))).toHaveLength(0);

    // In its own area: no hint.
    t.script.push({ text: "Budgeten ser bra ut." });
    await martin.waitForRun((await martin.send(mine.id, "Hur ser budget och fakturor ut den här veckan?")).runId!);
    expect(systemPrompt()).not.toContain("Uppgiften verkar ligga utanför ditt område.");

    // An archived bot is not suggested.
    await fredrik.post(`/bots/${theirs.id}/archive`);
    t.script.push({ text: "Ok." });
    await martin.waitForRun((await martin.send(mine.id, "Skriv om zebrafiske och xylofonmusik och yakuller")).runId!);
    const after = systemPrompt();
    expect(after).toContain(sport.name);
    expect(after).not.toContain(`[id: ${theirs.id}]`);
    expect(t.script.requests).toHaveLength(3);
    // Leave no archived bot behind for Fredrik (other files count his bots' colours).
    expect((await fredrik.del(`/bots/${theirs.id}`, { confirmName: theirs.name })).status).toBe(200);
  });
});
