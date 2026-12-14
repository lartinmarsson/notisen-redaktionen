import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  approvals,
  bots,
  browserScreenshots,
  connectors,
  connectorTriggers,
  events,
  runs,
  slackEvents,
  triggerPolls,
  vaultUsage,
} from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
const TAG = `ret${randomBytes(4).toString("hex")}`;
const DAY = 24 * 3600_000;
let connectorId = "";

beforeAll(async () => {
  t = await startHub({ config: { activityRetentionMonths: 12 } });
  martin = await t.login("Martin");
  const [c] = await t.hub.ctx.db
    .insert(connectors)
    .values({ slug: `${TAG}-c`, name: `Retention ${TAG}`, iconInitial: "R", iconColor: "#000000", kind: "remote", authMode: "none", enabled: false })
    .returning();
  connectorId = c!.id;
});
afterAll(async () => {
  // The connector's triggers and their polls go with it (ON DELETE CASCADE, which the log trigger allows).
  await t.hub.ctx.db.delete(connectors).where(eq(connectors.id, connectorId));
  await t.close();
});

/** A bot with a connector trigger, an old and a new row in each log table. */
async function seedLogs(label: string) {
  const { db } = t.hub.ctx;
  const bot = await martin.createBot(t);
  const [trigger] = await db
    .insert(connectorTriggers)
    .values({
      botId: bot.id,
      ownerId: martin.user.id,
      connectorId,
      kind: "mail",
      name: `${TAG} ${label}`,
      task: "Läs",
      filter: {} as never,
      paused: true,
    })
    .returning();
  const old = new Date(Date.now() - 400 * DAY);
  const recent = new Date(Date.now() - 300 * DAY);
  const ev = await db
    .insert(events)
    .values([
      { actorType: "system", type: "settings.updated", objectType: TAG, payload: { label, age: "old" }, createdAt: old },
      { actorType: "system", type: "settings.updated", objectType: TAG, payload: { label, age: "recent" }, createdAt: recent },
    ])
    .returning({ id: events.id });
  const poll = { triggerId: trigger!.id, botId: bot.id, connectorId, tool: "list_mail", outcome: "ok" as const };
  const tp = await db
    .insert(triggerPolls)
    .values([
      { ...poll, createdAt: old },
      { ...poll, createdAt: recent },
    ])
    .returning({ id: triggerPolls.id });
  const usage = { ownerId: martin.user.id, loginId: TAG, loginTitle: "Bank", botId: bot.id, domain: "bank.example", outcome: "filled" as const };
  const vu = await db
    .insert(vaultUsage)
    .values([
      { ...usage, createdAt: old },
      { ...usage, createdAt: recent },
    ])
    .returning({ id: vaultUsage.id });
  return { bot, trigger: trigger!, ids: { events: ev.map((r) => r.id), polls: tp.map((r) => r.id), usage: vu.map((r) => r.id) } };
}

async function left(ids: { events: string[]; polls: string[]; usage: string[] }) {
  const { db } = t.hub.ctx;
  // Rows come back in no particular order: report the ids still there in the order the test gave them.
  const kept = (wanted: string[], rows: { id: string }[]) => {
    const found = new Set(rows.map((r) => r.id));
    return wanted.filter((id) => found.has(id));
  };
  return {
    events: kept(ids.events, await db.select({ id: events.id }).from(events).where(inArray(events.id, ids.events))),
    polls: kept(ids.polls, await db.select({ id: triggerPolls.id }).from(triggerPolls).where(inArray(triggerPolls.id, ids.polls))),
    usage: kept(ids.usage, await db.select({ id: vaultUsage.id }).from(vaultUsage).where(inArray(vaultUsage.id, ids.usage))),
  };
}

const summaries = () =>
  t.hub.ctx.db
    .select()
    .from(events)
    .where(eq(events.type, "retention.pruned"))
    .then((rows) => rows);

describe("G-09: retention of the log tables (M9 step C)", () => {
  it("the log tables reject UPDATE, DELETE and TRUNCATE outside retention", async () => {
    const { db } = t.hub.ctx;
    const { ids } = await seedLogs("guard");
    for (const table of ["events", "trigger_polls", "vault_usage"]) {
      await expect(db.execute(sql.raw(`update ${table} set created_at = created_at`))).rejects.toThrow();
      await expect(db.execute(sql.raw(`delete from ${table} where created_at < now() - interval '1 day'`))).rejects.toThrow();
      await expect(db.execute(sql.raw(`truncate ${table} cascade`))).rejects.toThrow();
    }
    const failing = await t.hub.database.pool.query("delete from trigger_polls").catch((e: Error) => e.message);
    expect(failing).toMatch(/trigger_polls is append-only \(DELETE rejected\)/);
    // A setting left over from another transaction does not open the door either.
    await db.execute(sql`select set_config('redaktionen.retention_before', '', false)`);
    await expect(db.execute(sql`delete from events where object_type = ${TAG}`)).rejects.toThrow();
    expect(await left(ids)).toEqual({ events: ids.events, polls: ids.polls, usage: ids.usage });
  });

  it("the daily run deletes rows older than 12 months, keeps newer ones, and logs one summary row", async () => {
    const { db } = t.hub.ctx;
    const before = await summaries();
    const { ids } = await seedLogs("prune");
    const result = await t.hub.ctx.proactive.tick().then(() => summaries());
    const mine = result.filter((r) => !before.some((b) => b.id === r.id));
    expect(mine).toHaveLength(1);
    const row = mine[0]!;
    expect(row.actorType).toBe("system");
    expect(row.ownerId).toBeNull();
    const payload = row.payload as {
      months: number;
      cutoff: string;
      deleted: { events: number; trigger_polls: number; vault_usage: number };
      total: number;
      summary: string;
    };
    expect(payload.months).toBe(12);
    // The guard test's old rows go too: 2 seeded by each test, one old per table.
    expect(payload.deleted.events).toBeGreaterThanOrEqual(2);
    expect(payload.deleted.trigger_polls).toBeGreaterThanOrEqual(2);
    expect(payload.deleted.vault_usage).toBeGreaterThanOrEqual(2);
    expect(payload.total).toBe(payload.deleted.events + payload.deleted.trigger_polls + payload.deleted.vault_usage);
    expect(payload.summary).toMatch(new RegExp(`^rensade ${payload.total} poster äldre än \\d{4}-\\d{2}-\\d{2}$`));
    const cutoff = new Date(payload.cutoff).getTime();
    expect(Math.abs(cutoff - (Date.now() - 365 * DAY))).toBeLessThan(3 * DAY);
    expect(await left(ids)).toEqual({ events: [ids.events[1]], polls: [ids.polls[1]], usage: [ids.usage[1]] });

    // Once a day: a second pass the same day does nothing and writes no second row.
    await seedLogs("same-day");
    await t.hub.ctx.proactive.tick();
    expect((await summaries()).length).toBe(before.length + 1);
    expect(
      await db
        .select({ id: events.id })
        .from(events)
        .where(and(eq(events.objectType, TAG), sql`created_at < now() - interval '13 months'`)),
    ).toHaveLength(1);
  });

  it("ACTIVITY_RETENTION_MONTHS=0 keeps everything; foreign-key actions still work on the logs", async () => {
    const { db } = t.hub.ctx;
    const config = t.hub.ctx.config;
    const { bot, trigger, ids } = await seedLogs("forever");
    const before = (await summaries()).length;
    config.activityRetentionMonths = 0;
    try {
      expect(await t.hub.ctx.retention.tick()).toBeNull();
      expect(await t.hub.ctx.retention.prune()).toBeNull();
    } finally {
      config.activityRetentionMonths = 12;
    }
    expect((await summaries()).length).toBe(before);
    expect(await left(ids)).toEqual({ events: ids.events, polls: ids.polls, usage: ids.usage });

    // A run outside the daily step (prune without the once-a-day check) takes the old rows and logs its own row.
    const run = await t.hub.ctx.retention.prune();
    // (the same-day test's old rows are still there, so at least 1 per table)
    expect(run!.months).toBe(12);
    for (const n of Object.values(run!.deleted)) expect(n).toBeGreaterThanOrEqual(1);
    expect(run!.summary).toBe(`rensade ${run!.total} poster äldre än ${run!.summary.slice(-10)}`);
    expect(await left(ids)).toEqual({ events: [ids.events[1]], polls: [ids.polls[1]], usage: [ids.usage[1]] });
    expect((await summaries()).length).toBe(before + 1);

    // Deleting the trigger takes its polls (CASCADE); deleting the bot clears vault_usage.bot_id (SET NULL).
    await db.delete(connectorTriggers).where(eq(connectorTriggers.id, trigger.id));
    expect((await left(ids)).polls).toEqual([]);
    await db.delete(bots).where(eq(bots.id, bot.id));
    const [usage] = await db.select().from(vaultUsage).where(eq(vaultUsage.id, ids.usage[1]!));
    expect(usage!.botId).toBeNull();
  });

  it("Slack's dedup keys (slack_events) are kept a week", async () => {
    const { db } = t.hub.ctx;
    const bot = await martin.createBot(t);
    await db.insert(slackEvents).values([
      { botId: bot.id, key: `${TAG}:gammal`, createdAt: new Date(Date.now() - 8 * DAY) },
      { botId: bot.id, key: `${TAG}:ny`, createdAt: new Date(Date.now() - 6 * DAY) },
    ]);
    await t.hub.ctx.retention.pruneSlackEvents();
    const keys = (await db.select().from(slackEvents).where(eq(slackEvents.botId, bot.id))).map((r) => r.key);
    expect(keys).toEqual([`${TAG}:ny`]);
  });

  it("browser screenshots are kept BROWSER_SCREENSHOT_RETENTION_DAYS, except a parked run's and an open card's", async () => {
    const { db, config } = t.hub.ctx;
    expect(config.browserScreenshotRetentionDays).toBe(14);
    const bot = await martin.createBot(t);
    t.script.push({ text: "Klart." });
    const done = await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    // A parked run in the same thread (the thread's earlier run has ended).
    const [parked] = await db
      .insert(runs)
      .values({ botId: bot.id, threadId: done.threadId, trigger: "message", status: "waiting_approval" })
      .returning();
    const old = new Date(Date.now() - 20 * DAY);
    const shot = (runId: string, createdAt: Date) => ({
      ownerId: martin.user.id,
      botId: bot.id,
      runId,
      purpose: "approval" as const,
      data: Buffer.from(TAG),
      createdAt,
    });
    const [oldDone, recent, oldParked, oldOpenCard, oldDecidedCard] = await db
      .insert(browserScreenshots)
      .values([
        shot(done.id, old),
        shot(done.id, new Date(Date.now() - DAY)),
        shot(parked!.id, old),
        shot(done.id, old),
        shot(done.id, old),
      ])
      .returning({ id: browserScreenshots.id });
    const card = (screenshotId: string, status: "pending" | "allowed_once") => ({
      runId: done.id,
      botId: bot.id,
      ownerId: martin.user.id,
      threadId: done.threadId,
      toolCallId: randomUUID(),
      tool: "browser_click",
      categories: [],
      summary: TAG,
      arguments: {},
      browser: { screenshotId } as never,
      status,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const cards = await db
      .insert(approvals)
      .values([card(oldOpenCard!.id, "pending"), card(oldDecidedCard!.id, "allowed_once")])
      .returning({ id: approvals.id });
    try {
      expect(await t.hub.ctx.retention.pruneScreenshots()).toBeGreaterThanOrEqual(2);
      const ours = [oldDone, recent, oldParked, oldOpenCard, oldDecidedCard].map((s) => s!.id);
      const left = (await db.select({ id: browserScreenshots.id }).from(browserScreenshots).where(inArray(browserScreenshots.id, ours))).map(
        (r) => r.id,
      );
      expect(left.sort()).toEqual([recent!.id, oldParked!.id, oldOpenCard!.id].sort());

      // 0 keeps them forever.
      config.browserScreenshotRetentionDays = 0;
      await db.update(runs).set({ status: "stopped" }).where(eq(runs.id, parked!.id));
      expect(await t.hub.ctx.retention.pruneScreenshots()).toBe(0);
      config.browserScreenshotRetentionDays = 14;
      // Once the run has ended, its screenshots go too.
      await t.hub.ctx.retention.pruneScreenshots();
      expect((await db.select().from(browserScreenshots).where(eq(browserScreenshots.id, oldParked!.id))).length).toBe(0);
    } finally {
      config.browserScreenshotRetentionDays = 14;
      await db.update(runs).set({ status: "stopped" }).where(eq(runs.id, parked!.id));
      await db
        .update(approvals)
        .set({ status: "cancelled" })
        .where(inArray(approvals.id, cards.map((c) => c.id)));
    }
  });
});
