import type { AutomationItem, BoardTrigger, Routine, Skill, Webhook } from "@redaktionen/shared";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { nextRuns } from "../src/automation/schedule.js";
import { boardTriggers, bots, routineRuns, routines, users, webhooks } from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Monday 23 March 2026, 09.00 in Stockholm. */
const clock = {
  t: new Date("2026-03-23T08:00:00Z"),
  now() {
    return new Date(this.t);
  },
};

let t: TestHub;
let martin: Client;
let fredrik: Client;
const created: string[] = [];

beforeAll(async () => {
  t = await startHub({ clock });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterEach(async () => {
  const { db } = t.hub.ctx;
  await t.hub.ctx.engine.idle();
  if (created.length) {
    await db.delete(routines).where(inArray(routines.botId, created));
    await db.delete(webhooks).where(inArray(webhooks.botId, created));
    await db.delete(boardTriggers).where(inArray(boardTriggers.botId, created));
    await db.update(bots).set({ scanEnabled: false, scanNextAt: null, proactivePausedUntil: null }).where(inArray(bots.id, created));
  }
});
afterAll(async () => {
  await t.hub.ctx.db.update(users).set({ briefNextAt: null }).where(eq(users.id, martin.user.id));
  await t.close();
});

async function newBot(c: Client = martin) {
  const bot = await c.createBot(t, { selfCheck: "off" });
  created.push(bot.id);
  return bot;
}

const weekly = (days: number[], times: string[]) => ({ kind: "weekly" as const, days, times });

async function automations(c: Client, days?: number): Promise<{ from: string; until: string; items: AutomationItem[] }> {
  const res = await c.get(`/automations${days === undefined ? "" : `?days=${days}`}`);
  expect(res.status).toBe(200);
  return res.body;
}

describe("groups on routines, webhooks, board triggers and skills (M5 step C)", () => {
  it("are optional, trimmed, at most 60 characters, and '' or null means none", async () => {
    const bot = await newBot();
    const r = await martin.post(`/bots/${bot.id}/routines`, { name: "R", task: "Gör R", schedule: weekly([1], ["10:00"]), group: "  Ekonomi  " });
    expect(r.status).toBe(201);
    expect((r.body.routine as Routine).group).toBe("Ekonomi");
    const none = await martin.post(`/bots/${bot.id}/routines`, { name: "R2", task: "Gör R2", schedule: weekly([1], ["10:00"]) });
    expect(none.body.routine.group).toBeNull();
    expect(
      (await martin.post(`/bots/${bot.id}/routines`, { name: "R3", task: "x", schedule: weekly([1], ["10:00"]), group: "x".repeat(61) })).status,
    ).toBe(400);
    // Exactly 60 after trimming is fine.
    expect((await martin.patch(`/routines/${none.body.routine.id}`, { group: ` ${"y".repeat(60)} ` })).body.routine.group).toBe("y".repeat(60));
    expect((await martin.patch(`/routines/${r.body.routine.id}`, { group: "   " })).body.routine.group).toBeNull();
    expect((await martin.patch(`/routines/${none.body.routine.id}`, { name: "R2b" })).body.routine.group).toBe("y".repeat(60)); // untouched
    expect((await martin.patch(`/routines/${none.body.routine.id}`, { group: null })).body.routine.group).toBeNull();

    const w = await martin.post(`/bots/${bot.id}/webhooks`, { name: "W", task: "Sammanfatta", group: "Order" });
    expect((w.body.webhook as Webhook).group).toBe("Order");
    expect((await martin.patch(`/webhooks/${w.body.webhook.id}`, { group: "" })).body.webhook.group).toBeNull();
    expect((await martin.get(`/webhooks/${w.body.webhook.id}`)).body.webhook.group).toBeNull();

    const b = await martin.post(`/bots/${bot.id}/board-triggers`, { name: "B", task: "Svara", group: "Tavlan" });
    expect((b.body.trigger as BoardTrigger).group).toBe("Tavlan");
    expect((await martin.patch(`/board-triggers/${b.body.trigger.id}`, { group: "Annat" })).body.trigger.group).toBe("Annat");
    expect((await martin.get(`/bots/${bot.id}/board-triggers`)).body.triggers[0].group).toBe("Annat");

    const s = await martin.post(`/bots/${bot.id}/skills`, { name: "Rapport", description: "Skriv rapporten", steps: ["a"], group: "Ekonomi" });
    expect(s.status).toBe(201);
    const skill = s.body.skill as Skill;
    expect(skill.group).toBe("Ekonomi");
    // Changing only the group makes no new version.
    const moved = (await martin.patch(`/bots/${bot.id}/skills/${skill.id}`, { group: " Rapporter " })).body.skill as Skill;
    expect(moved.group).toBe("Rapporter");
    expect(moved.version).toBe(skill.version);
    expect((await martin.get(`/bots/${bot.id}/skills/${skill.id}/versions`)).body.versions).toHaveLength(1);
    expect((await martin.patch(`/bots/${bot.id}/skills/${skill.id}`, { group: "z".repeat(61) })).status).toBe(400);
    await martin.del(`/bots/${bot.id}/skills/${skill.id}`);
  });
});

describe("GET /automations (M5 step C)", () => {
  it("lists routines, webhooks, board triggers, scans and the brief with schedule, state, last and next runs", async () => {
    const bot = await newBot();
    const { db } = t.hub.ctx;
    const daily = (
      await martin.post(`/bots/${bot.id}/routines`, { name: "Dagligen", task: "x", schedule: weekly([1, 2, 3, 4, 5, 6, 7], ["10:00"]), group: "G" })
    ).body.routine as Routine;
    await martin.post(`/bots/${bot.id}/routines`, { name: "Ofta", task: "x", schedule: { kind: "interval", minutes: 15 } });
    const paused = (await martin.post(`/bots/${bot.id}/routines`, { name: "Pausad", task: "x", schedule: weekly([1], ["10:00"]) })).body
      .routine as Routine;
    await martin.post(`/routines/${paused.id}/pause`);
    const hook = (await martin.post(`/bots/${bot.id}/webhooks`, { name: "Ordrar", task: "x" })).body.webhook as Webhook;
    const trig = (await martin.post(`/bots/${bot.id}/board-triggers`, { name: "Frågor", task: "x" })).body.trigger as BoardTrigger;
    expect((await martin.patch(`/bots/${bot.id}/scan`, { enabled: true })).status).toBe(200);
    await martin.patch("/notifications/settings", { brief: { enabled: true, time: "07:00" } });

    // A failed last run on the daily routine.
    await db.insert(routineRuns).values({
      routineId: daily.id,
      botId: bot.id,
      trigger: "schedule",
      status: "failed",
      scheduledFor: new Date("2026-03-22T09:00:00Z"),
      error: "Fel",
      createdAt: new Date("2026-03-22T09:00:00Z"),
      startedAt: new Date("2026-03-22T09:00:01Z"),
      endedAt: new Date("2026-03-22T09:01:00Z"),
    });
    // A skipped one later does not count as the last run.
    await db.insert(routineRuns).values({
      routineId: daily.id,
      botId: bot.id,
      trigger: "schedule",
      status: "skipped",
      skipReason: "previous_active",
      scheduledFor: new Date("2026-03-22T10:00:00Z"),
      createdAt: new Date("2026-03-22T10:00:00Z"),
    });

    const res = await automations(martin);
    expect(res.from).toBe("2026-03-23T08:00:00.000Z");
    expect(res.until).toBe("2026-03-30T08:00:00.000Z");
    const mine = res.items.filter((i) => i.botId === bot.id);
    expect(mine.map((i) => `${i.kind}:${i.name}`)).toEqual([
      "scan:Genomsökning",
      "routine:Dagligen",
      "routine:Ofta",
      "routine:Pausad",
      "webhook:Ordrar",
      "board_trigger:Frågor",
    ]);
    const by = (name: string) => mine.find((i) => i.name === name)!;

    expect(by("Dagligen")).toMatchObject({
      kind: "routine",
      id: daily.id,
      botName: bot.name,
      group: "G",
      scheduled: true,
      description: "Varje dag kl. 10:00",
      state: "active",
      pausedReason: null,
      attention: "last_run_failed",
      lastRun: { at: "2026-03-22T09:00:01.000Z", outcome: "failed", runId: null },
      nextRunAt: "2026-03-23T09:00:00.000Z",
      runTimesCapped: false,
    });
    expect(by("Dagligen").runTimes).toHaveLength(7);
    expect(by("Dagligen").runTimes[6]).toBe("2026-03-29T08:00:00.000Z"); // summer time from 29 March

    // Every 15 minutes for 7 days: capped.
    expect(by("Ofta").runTimes).toHaveLength(100);
    expect(by("Ofta").runTimesCapped).toBe(true);
    expect(by("Ofta").runTimes.slice(0, 2)).toEqual(["2026-03-23T08:15:00.000Z", "2026-03-23T08:30:00.000Z"]);
    expect(by("Ofta").attention).toBeNull();
    expect(by("Ofta").lastRun).toBeNull();

    expect(by("Pausad")).toMatchObject({ state: "paused", pausedReason: "owner", nextRunAt: null, runTimes: [], attention: null });

    expect(by("Ordrar")).toMatchObject({
      kind: "webhook",
      id: hook.id,
      scheduled: false,
      state: "active",
      nextRunAt: null,
      runTimes: [],
      runTimesCapped: false,
    });
    expect(by("Frågor")).toMatchObject({ kind: "board_trigger", id: trig.id, scheduled: false, state: "active", runTimes: [] });

    const scan = by("Genomsökning");
    expect(scan).toMatchObject({ kind: "scan", id: bot.id, group: null, scheduled: true, state: "active", pausedReason: null });
    expect(scan.nextRunAt).not.toBeNull();
    expect(scan.runTimes[0]).toBe(scan.nextRunAt);
    expect(scan.description).toBe((await martin.get(`/bots/${bot.id}/scan`)).body.scan.description);

    const brief = res.items.find((i) => i.kind === "brief")!;
    expect(res.items[0]).toBe(brief);
    expect(brief).toMatchObject({ id: martin.user.id, name: "Morgonbrief", scheduled: true, state: "active", description: "Vardagar kl. 07:00" });
    const settings = (await martin.get("/notifications/settings")).body.settings;
    expect(brief.nextRunAt).toBe(settings.brief.nextBriefAt);
    // Tuesday to Friday at 06:00 UTC, and Monday 30 March at 05:00 UTC (summer time): inside the window.
    expect(brief.runTimes).toEqual(["24", "25", "26", "27"].map((d) => `2026-03-${d}T06:00:00.000Z`).concat("2026-03-30T05:00:00.000Z"));

    // A shorter window.
    const one = await automations(martin, 1);
    expect(one.until).toBe("2026-03-24T08:00:00.000Z");
    const dailyOne = one.items.find((i) => i.id === daily.id)!;
    expect(dailyOne.runTimes).toEqual(["2026-03-23T09:00:00.000Z"]);
    expect(nextRuns(daily.schedule, clock.now(), clock.now(), 1).map((d) => d.toISOString())).toEqual(dailyOne.runTimes);

    // Bounds.
    expect((await martin.get("/automations?days=0")).status).toBe(400);
    expect((await martin.get("/automations?days=15")).status).toBe(400);
    expect((await martin.get("/automations?days=14")).status).toBe(200);
  });

  it("flags a routine paused after failures, a scan paused by its budget, and things that are off", async () => {
    const bot = await newBot();
    const { db } = t.hub.ctx;
    const r = (await martin.post(`/bots/${bot.id}/routines`, { name: "Trasig", task: "x", schedule: weekly([1], ["10:00"]) })).body
      .routine as Routine;
    await db
      .update(routines)
      .set({ status: "paused", pausedReason: "failures", consecutiveFailures: 3, nextRunAt: null })
      .where(eq(routines.id, r.id));
    await martin.patch(`/bots/${bot.id}/scan`, { enabled: true });
    await db
      .update(bots)
      .set({ proactivePausedUntil: new Date("2026-03-23T23:00:00Z") })
      .where(eq(bots.id, bot.id));
    const off = await newBot();
    await martin.patch("/notifications/settings", { brief: { enabled: false } });
    try {
      const { items } = await automations(martin);
      expect(items.find((i) => i.id === r.id)).toMatchObject({
        state: "paused",
        pausedReason: "failures",
        attention: "paused_after_failures",
        nextRunAt: null,
        runTimes: [],
      });
      expect(items.find((i) => i.kind === "scan" && i.botId === bot.id)).toMatchObject({
        state: "paused",
        pausedReason: "budget",
        nextRunAt: null,
        runTimes: [],
      });
      expect(items.find((i) => i.kind === "scan" && i.botId === off.id)).toMatchObject({
        state: "off",
        pausedReason: null,
        nextRunAt: null,
        runTimes: [],
      });
      expect(items.find((i) => i.kind === "brief")).toMatchObject({ state: "off", nextRunAt: null, runTimes: [] });
    } finally {
      await martin.patch("/notifications/settings", { brief: { enabled: true } });
    }
  });

  it("is only ever the logged-in person's own", async () => {
    const bot = await newBot();
    await martin.post(`/bots/${bot.id}/routines`, { name: "Hemlig", task: "x", schedule: weekly([1], ["10:00"]) });
    const theirs = await automations(fredrik);
    expect(theirs.items.some((i) => i.botId === bot.id)).toBe(false);
    expect(theirs.items.filter((i) => i.kind === "brief").map((i) => i.id)).toEqual([fredrik.user.id]);
    const res = await fetch(`${t.baseUrl}/automations`);
    expect(res.status).toBe(401);
  });
});
