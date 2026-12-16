import { coveredMs, type BotMetrics, type MetricFigures } from "@redaktionen/shared";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { approvals, messageFeedback, messages, runs, suggestions, toolCalls } from "../db/schema.js";
import { stockholmParts, stockholmTime } from "../automation/schedule.js";

/**
 * Metrics per bot (L-07), over 7, 30 or 90 days and per Stockholm week (Monday start):
 * - suggestions: of the bot's suggestions made in the period and decided, the share accepted (or made into a routine);
 * - runs without correction: of the counted runs, the share that needed no correction. Counted = the bot's tasks
 *   (every trigger except scan, reflection, brief and group routing) created in the period that completed or were
 *   stopped by the owner. Without correction = completed, and no thumbs down on any of its answers, no self-check
 *   correction and no independent-review remarks. (Failed runs and runs stopped by a pause, the budget or the
 *   emergency stop are not counted: they say nothing about the answer's quality.)
 * - cost per run: every run of the bot created in the period (any kind), total cost / runs.
 */

const NOT_TASKS = ["scan", "reflection", "brief", "group_routing"];
const share = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 10_000) / 10_000);

interface RunFact {
  createdAt: Date;
  trigger: string;
  status: string;
  stopKind: string | null;
  checkStatus: string | null;
  reviewStatus: string | null;
  costUsd: number;
  thumbsDown: boolean;
  refused: boolean;
}

function figures(runRows: RunFact[], sugg: { status: string }[]): MetricFigures {
  const tasks = runRows.filter((r) => !NOT_TASKS.includes(r.trigger));
  const counted = tasks.filter((r) => r.status === "completed" || (r.status === "stopped" && r.stopKind === "user"));
  const thumbsDown = counted.filter((r) => r.thumbsDown).length;
  const selfCheckCorrected = counted.filter((r) => r.checkStatus === "corrected").length;
  const reviewRemarks = counted.filter((r) => r.reviewStatus === "remarks").length;
  const stoppedByOwner = counted.filter((r) => r.status === "stopped").length;
  const withoutCorrection = counted.filter(
    (r) => r.status === "completed" && !r.thumbsDown && r.checkStatus !== "corrected" && r.reviewStatus !== "remarks",
  ).length;
  const decided = sugg.filter((s) => s.status === "accepted" || s.status === "routine" || s.status === "dismissed").length;
  const accepted = sugg.filter((s) => s.status === "accepted" || s.status === "routine").length;
  const totalUsd = Math.round(runRows.reduce((sum, r) => sum + r.costUsd, 0) * 1_000_000) / 1_000_000;
  return {
    suggestions: { accepted, decided, share: share(accepted, decided) },
    runs: {
      withoutCorrection,
      failed: tasks.filter(r => r.status === "failed").length,
      withRefusal: tasks.filter(r => r.refused).length,
      counted: counted.length,
      share: share(withoutCorrection, counted.length),
      thumbsDown,
      selfCheckCorrected,
      reviewRemarks,
      stoppedByOwner,
    },
    cost: { totalUsd, runs: runRows.length, perRunUsd: runRows.length ? Math.round((totalUsd / runRows.length) * 1_000_000) / 1_000_000 : null },
  };
}

/** Monday 00:00 (Stockholm) of the week `d` is in. */
function weekStartOf(d: Date): Date {
  const p = stockholmParts(d);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day - (p.weekday - 1)));
  return stockholmTime(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), 0, 0);
}

function nextWeek(start: Date): Date {
  const p = stockholmParts(start);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day + 7));
  return stockholmTime(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), 0, 0);
}

export async function botMetrics(db: DbOrTx, botId: string, days: number, now: Date): Promise<BotMetrics> {
  const until = now;
  const from = new Date(now.getTime() - days * 24 * 3600_000);
  const runRows = await db
    .select({
      id: runs.id,
      createdAt: runs.createdAt,
      startedAt: runs.startedAt,
      endedAt: runs.endedAt,
      tokensIn: runs.tokensIn,
      tokensOut: runs.tokensOut,
      trigger: runs.trigger,
      status: runs.status,
      stopKind: runs.stopKind,
      checkStatus: runs.checkStatus,
      reviewStatus: runs.reviewStatus,
      costUsd: runs.costUsd,
      // Qualify both sides. Drizzle otherwise removes the outer table from a single-table SELECT.
      refused: sql<boolean>`exists (select 1 from ${toolCalls} tc
        where tc.run_id = "runs"."id" and tc.bot_id = "runs"."bot_id"
          and tc.outcome = 'refused' and tc.error_code is distinct from 'memory_deferred')`,
    })
    .from(runs)
    .where(and(eq(runs.botId, botId), gte(runs.createdAt, from), lt(runs.createdAt, until)));
  const ids = runRows.map((r) => r.id);
  const down = new Set<string>();
  const waits = new Map<string, [number, number][]>();
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    const [cards, rows] = await Promise.all([
      db.select({ runId: approvals.runId, start: approvals.createdAt, end: approvals.decidedAt })
        .from(approvals).where(inArray(approvals.runId, chunk)),
      db
      .selectDistinct({ runId: messages.runId })
      .from(messageFeedback)
      .innerJoin(messages, eq(messages.id, messageFeedback.messageId))
      .where(and(inArray(messages.runId, chunk), eq(messageFeedback.rating, "down"))),
    ]);
    for (const card of cards) {
      if (!card.end) continue;
      const list = waits.get(card.runId) ?? [];
      list.push([card.start.getTime(), card.end.getTime()]);
      waits.set(card.runId, list);
    }
    for (const r of rows) if (r.runId) down.add(r.runId);
  }
  const facts: RunFact[] = runRows.map((r) => ({ ...r, thumbsDown: down.has(r.id) }));
  const sugg = await db
    .select({ status: suggestions.status, createdAt: suggestions.createdAt })
    .from(suggestions)
    .where(and(eq(suggestions.botId, botId), gte(suggestions.createdAt, from), lt(suggestions.createdAt, until)));

  const weeks: BotMetrics["weeks"] = [];
  for (let start = weekStartOf(from); start < until; start = nextWeek(start)) {
    const end = nextWeek(start);
    const wFrom = start < from ? from : start;
    const wUntil = end > until ? until : end;
    const inside = (d: Date) => d >= wFrom && d < wUntil;
    const p = stockholmParts(start);
    weeks.push({
      ...figures(
        facts.filter((r) => inside(r.createdAt)),
        sugg.filter((s) => inside(s.createdAt)),
      ),
      weekStart: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`,
      from: wFrom.toISOString(),
      until: wUntil.toISOString(),
    });
  }
  // Keep the summary cheap. No transcripts, model context or individual tool results.
  const elapsed: number[] = [];
  let totalMs = 0, approvalMs = 0, approvalsCount = 0, tokensIn = 0, tokensOut = 0;
  for (const row of runRows) {
    if (row.status !== "completed" || NOT_TASKS.includes(row.trigger) || !row.startedAt || !row.endedAt) continue;
    const start = row.startedAt.getTime(), end = row.endedAt.getTime();
    if (end < start) continue;
    const intervals = waits.get(row.id) ?? [];
    elapsed.push(end - start);
    totalMs += end - start;
    approvalMs += coveredMs(intervals, start, end);
    approvalsCount += intervals.length;
    tokensIn += row.tokensIn;
    tokensOut += row.tokensOut;
  }
  elapsed.sort((a, b) => a - b);
  const n = elapsed.length;
  const performance = n ? {
    completed: n, totalMs, approvalMs, approvals: approvalsCount, tokensIn, tokensOut,
    medianMs: (elapsed[Math.floor((n - 1) / 2)]! + elapsed[Math.floor(n / 2)]!) / 2,
    p90Ms: elapsed[Math.ceil(n * 0.9) - 1]!,
  } : undefined;
  return { botId, days, from: from.toISOString(), until: until.toISOString(), ...figures(facts, sugg), weeks, performance };
}
