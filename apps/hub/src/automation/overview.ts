import {
  AUTOMATION_RUN_TIMES_MAX,
  type AutomationAttention,
  type AutomationItem,
  type AutomationKind,
  type AutomationRunStatus,
  type AutomationsResponse,
  type RoutineSchedule,
  type RunStatus,
} from "@redaktionen/shared";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import type { AppContext } from "../context.js";
import {
  boardTriggerEvents,
  boardTriggers,
  bots,
  briefs,
  connectors,
  connectorTriggerEvents,
  connectorTriggers,
  routineRuns,
  routines,
  runs,
  webhookEvents,
  webhooks,
} from "../db/schema.js";
import type { UserRow } from "../services/serialize.js";
import { iso } from "../lib/time.js";
import { nextWorkDayAt } from "../proactive/notifications.js";
import { scanScheduleOf, workHoursOf } from "../proactive/worktime.js";
import { isOnce } from "./routines.js";
import { describeSchedule, nextOccurrence } from "./schedule.js";

type LastRun = AutomationItem["lastRun"];

const KIND_ORDER: AutomationKind[] = ["brief", "scan", "routine", "webhook", "board_trigger", "connector_trigger"];

/** A run's status as an automation outcome. */
function outcomeOf(status: RunStatus): AutomationRunStatus {
  return status === "waiting_approval" ? "waiting" : status;
}

/**
 * Scheduled times from `first` (the stored next run, also when it is already due) up to `until`, at most
 * AUTOMATION_RUN_TIMES_MAX.
 */
function timesIn(schedule: RoutineSchedule, first: Date | null, anchor: Date, until: Date): { runTimes: string[]; runTimesCapped: boolean } {
  const out: string[] = [];
  let t = first;
  while (t && t.getTime() < until.getTime()) {
    if (out.length === AUTOMATION_RUN_TIMES_MAX) return { runTimes: out, runTimesCapped: true };
    out.push(iso(t));
    t = nextOccurrence(schedule, t, anchor);
  }
  return { runTimes: out, runTimesCapped: false };
}

const attentionOf = (last: LastRun): AutomationAttention | null => (last?.outcome === "failed" ? "last_run_failed" : null);

/** GET /automations: everything automatic for one person, across their bots (not archived). */
export async function automationsFor(ctx: AppContext, user: UserRow, days: number): Promise<AutomationsResponse> {
  const { db } = ctx;
  const now = ctx.clock.now();
  const until = new Date(now.getTime() + days * 24 * 60 * 60_000);
  const own = await db
    .select()
    .from(bots)
    .where(and(eq(bots.ownerId, user.id), eq(bots.archived, false)))
    .orderBy(asc(bots.createdAt));
  const ids = own.map((b) => b.id);
  const items: AutomationItem[] = [];
  const botName = new Map(own.map((b) => [b.id, b.name]));

  // ---- the morning brief (one per person)
  const primary = own.find((b) => b.isPrimary) ?? null;
  const [lastBrief] = await db.select().from(briefs).where(eq(briefs.userId, user.id)).orderBy(desc(briefs.createdAt)).limit(1);
  const wh = workHoursOf(user);
  const briefSchedule: RoutineSchedule = { kind: "weekly", days: [...wh.days].sort(), times: [user.briefTime] };
  const briefNext = user.briefEnabled ? (user.briefNextAt ?? nextWorkDayAt(now, wh.days, user.briefTime)) : null;
  items.push({
    kind: "brief",
    id: user.id,
    botId: primary?.id ?? null,
    botName: primary?.name ?? null,
    name: "Morgonbrief",
    group: null,
    scheduled: true,
    description: describeSchedule(briefSchedule),
    state: user.briefEnabled ? "active" : "off",
    pausedReason: null,
    attention: null,
    lastRun: lastBrief
      ? { at: iso(lastBrief.createdAt), outcome: lastBrief.status === "done" ? "completed" : "running", runId: lastBrief.runId }
      : null,
    nextRunAt: briefNext ? iso(briefNext) : null,
    ...(briefNext ? timesIn(briefSchedule, briefNext, briefNext, until) : { runTimes: [], runTimesCapped: false }),
  });

  if (ids.length) {
    const [routineRows, hookRows, triggerRows, lastRoutineRuns, lastHookEvents, lastTriggerEvents, lastScans] = await Promise.all([
      db.select().from(routines).where(inArray(routines.botId, ids)),
      db.select().from(webhooks).where(inArray(webhooks.botId, ids)),
      db.select().from(boardTriggers).where(inArray(boardTriggers.botId, ids)),
      db
        .selectDistinctOn([routineRuns.routineId])
        .from(routineRuns)
        .where(and(inArray(routineRuns.botId, ids), ne(routineRuns.status, "skipped")))
        .orderBy(routineRuns.routineId, desc(routineRuns.createdAt)),
      db
        .selectDistinctOn([webhookEvents.webhookId])
        .from(webhookEvents)
        .where(and(inArray(webhookEvents.botId, ids), ne(webhookEvents.status, "skipped")))
        .orderBy(webhookEvents.webhookId, desc(webhookEvents.receivedAt)),
      db
        .selectDistinctOn([boardTriggerEvents.triggerId])
        .from(boardTriggerEvents)
        .where(and(inArray(boardTriggerEvents.botId, ids), ne(boardTriggerEvents.status, "skipped")))
        .orderBy(boardTriggerEvents.triggerId, desc(boardTriggerEvents.createdAt)),
      db
        .selectDistinctOn([runs.botId], { botId: runs.botId, id: runs.id, status: runs.status, startedAt: runs.startedAt, createdAt: runs.createdAt })
        .from(runs)
        .where(and(inArray(runs.botId, ids), eq(runs.trigger, "scan")))
        .orderBy(runs.botId, desc(runs.createdAt)),
    ]);
    const lastRoutine = new Map(lastRoutineRuns.map((r) => [r.routineId, r]));
    const lastHook = new Map(lastHookEvents.map((r) => [r.webhookId, r]));
    const lastTrigger = new Map(lastTriggerEvents.map((r) => [r.triggerId, r]));
    const lastScan = new Map(lastScans.map((r) => [r.botId, r]));
    const last = (
      r: { startedAt: Date | null; status: AutomationRunStatus; runId: string | null } | undefined,
      created: Date | undefined,
    ): LastRun => (r ? { at: iso(r.startedAt ?? created!), outcome: r.status, runId: r.runId } : null);

    // ---- scans (one per bot)
    for (const bot of own) {
      const schedule = scanScheduleOf(bot);
      const budgetPaused = bot.proactivePausedUntil && bot.proactivePausedUntil.getTime() > now.getTime();
      const s = lastScan.get(bot.id);
      const lastRun: LastRun = s ? { at: iso(s.startedAt ?? s.createdAt), outcome: outcomeOf(s.status), runId: s.id } : null;
      const next = bot.scanEnabled && !budgetPaused ? bot.scanNextAt : null;
      items.push({
        kind: "scan",
        id: bot.id,
        botId: bot.id,
        botName: bot.name,
        name: "Genomsökning",
        group: null,
        scheduled: true,
        description: describeSchedule(schedule),
        state: !bot.scanEnabled ? "off" : budgetPaused ? "paused" : "active",
        pausedReason: bot.scanEnabled && budgetPaused ? "budget" : null,
        attention: attentionOf(lastRun),
        lastRun,
        nextRunAt: next ? iso(next) : null,
        ...timesIn(schedule, next, bot.scanAnchorAt ?? next ?? now, until),
      });
    }

    for (const r of routineRows) {
      // Follow-ups the bots booked for themselves have their own list (GET /bots/:id/followups).
      if (isOnce(r.schedule)) continue;
      const l = lastRoutine.get(r.id);
      const lastRun = last(l, l?.createdAt);
      const next = r.status === "active" ? r.nextRunAt : null;
      items.push({
        kind: "routine",
        id: r.id,
        botId: r.botId,
        botName: botName.get(r.botId) ?? null,
        name: r.name,
        group: r.group,
        scheduled: true,
        description: describeSchedule(r.schedule),
        state: r.status,
        pausedReason: r.status === "paused" ? (r.pausedReason ?? "owner") : null,
        attention: r.status === "paused" && r.pausedReason === "failures" ? "paused_after_failures" : attentionOf(lastRun),
        lastRun,
        nextRunAt: next ? iso(next) : null,
        ...timesIn(r.schedule, next, r.anchorAt, until),
      });
    }

    for (const w of hookRows) {
      const l = lastHook.get(w.id);
      const lastRun = last(l, l?.receivedAt);
      items.push({
        kind: "webhook",
        id: w.id,
        botId: w.botId,
        botName: botName.get(w.botId) ?? null,
        name: w.name,
        group: w.group,
        scheduled: false,
        description: "När en händelse kommer till webhooken",
        state: w.paused ? "paused" : "active",
        pausedReason: w.paused ? "owner" : null,
        attention: attentionOf(lastRun),
        lastRun,
        nextRunAt: null,
        runTimes: [],
        runTimesCapped: false,
      });
    }

    for (const b of triggerRows) {
      const l = lastTrigger.get(b.id);
      const lastRun = last(l, l?.createdAt);
      items.push({
        kind: "board_trigger",
        id: b.id,
        botId: b.botId,
        botName: botName.get(b.botId) ?? null,
        name: b.name,
        group: b.group,
        scheduled: false,
        description: "När ett nytt inlägg på anslagstavlan matchar",
        state: b.paused ? "paused" : "active",
        pausedReason: b.paused ? "owner" : null,
        attention: attentionOf(lastRun),
        lastRun,
        nextRunAt: null,
        runTimes: [],
        runTimesCapped: false,
      });
    }

    // ---- M7 step C: connector triggers (event-started: new mail or files, found by polling)
    const connectorRows = await db
      .select({ trigger: connectorTriggers, connectorName: connectors.name })
      .from(connectorTriggers)
      .innerJoin(connectors, eq(connectors.id, connectorTriggers.connectorId))
      .where(inArray(connectorTriggers.botId, ids));
    const lastConnectorEvents = connectorRows.length
      ? await db
          .selectDistinctOn([connectorTriggerEvents.triggerId])
          .from(connectorTriggerEvents)
          .where(and(inArray(connectorTriggerEvents.botId, ids), ne(connectorTriggerEvents.status, "skipped")))
          .orderBy(connectorTriggerEvents.triggerId, desc(connectorTriggerEvents.createdAt))
      : [];
    const lastConnector = new Map(lastConnectorEvents.map((r) => [r.triggerId, r]));
    for (const { trigger: c, connectorName } of connectorRows) {
      const l = lastConnector.get(c.id);
      const lastRun = last(l, l?.createdAt);
      items.push({
        kind: "connector_trigger",
        id: c.id,
        botId: c.botId,
        botName: botName.get(c.botId) ?? null,
        name: c.name,
        group: c.group,
        scheduled: false,
        description: `${c.kind === "mail" ? "När ett nytt mejl" : "När en ny fil"} i ${connectorName} matchar (kollar var ${c.intervalMinutes}:e minut)`,
        state: c.paused ? "paused" : "active",
        pausedReason: c.paused ? (c.pausedReason ?? "owner") : null,
        attention:
          c.paused && c.pausedReason === "failures"
            ? "paused_after_failures"
            : c.paused && c.pausedReason === "not_pollable"
              ? "paused_not_pollable"
              : attentionOf(lastRun),
        lastRun,
        nextRunAt: null,
        runTimes: [],
        runTimesCapped: false,
      });
    }
  }

  const botOrder = new Map(own.map((b, i) => [b.id, i]));
  items.sort(
    (a, b) =>
      (a.kind === "brief" ? -1 : (botOrder.get(a.botId!) ?? 0)) - (b.kind === "brief" ? -1 : (botOrder.get(b.botId!) ?? 0)) ||
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.name.localeCompare(b.name, "sv"),
  );
  return { from: iso(now), until: iso(until), items };
}
