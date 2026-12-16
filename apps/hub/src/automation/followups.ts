import { FOLLOWUP_MAX_DAYS, FOLLOWUP_MAX_PER_BOT, FOLLOWUP_MIN_MINUTES, type Followup } from "@redaktionen/shared";
import { and, asc, eq, isNotNull, isNull, lt } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { bots, routines } from "../db/schema.js";
import { iso } from "../lib/time.js";
import { logActivity } from "../services/activity.js";
import type { BotRow } from "../services/serialize.js";
import { routineName } from "./parse.js";
import { IS_FOLLOWUP, isOnce, type RoutineRow } from "./routines.js";
import { parseWhen } from "./when.js";

/**
 * Follow-ups (schedule_followup): the bot books one run in its own thread for later. A follow-up is a
 * routines row with the schedule { kind: "once", at }, so the routine scheduler (next_run_at with a row
 * lock), the run queue and the run hooks are the same; the routine API never shows them.
 * Pending = next_run_at set. Once the scheduler takes it, next_run_at is null; such rows are cleared
 * after DONE_KEPT_DAYS.
 */

const DONE_KEPT_DAYS = 30;

/** The time a follow-up runs, or a Swedish reason (a time it cannot read, too soon or too far ahead). */
export function followupTime(nar: string, now: Date): { ok: true; at: Date } | { ok: false; reason: string } {
  const parsed = parseWhen(nar, now);
  if (!parsed.ok) return parsed;
  const ahead = parsed.at.getTime() - now.getTime();
  if (ahead < FOLLOWUP_MIN_MINUTES * 60_000) {
    return { ok: false, reason: `En uppföljning måste ligga minst ${FOLLOWUP_MIN_MINUTES} minuter fram i tiden.` };
  }
  if (ahead > FOLLOWUP_MAX_DAYS * 24 * 60 * 60_000) {
    return { ok: false, reason: `En uppföljning kan ligga högst ${FOLLOWUP_MAX_DAYS} dagar fram i tiden.` };
  }
  return parsed;
}

export function toFollowup(r: RoutineRow): Followup {
  return {
    id: r.id,
    botId: r.botId,
    name: r.name,
    task: r.task,
    dueAt: iso(r.nextRunAt ?? new Date(isOnce(r.schedule) ? r.schedule.at : r.createdAt)),
    createdAt: iso(r.createdAt),
  };
}

const pending = (botId: string) => and(eq(routines.botId, botId), IS_FOLLOWUP, isNotNull(routines.nextRunAt));

/** The bot's pending follow-ups, earliest first. */
export async function listFollowups(app: AppContext, botId: string): Promise<Followup[]> {
  const rows = await app.db.select().from(routines).where(pending(botId)).orderBy(asc(routines.nextRunAt));
  return rows.map(toFollowup);
}

export type CreateFollowupResult = { ok: true; followup: Followup } | { ok: false; reason: string };

/** Books a follow-up for the bot itself. The limit is checked with the bot's row locked. */
export async function createFollowup(
  app: AppContext,
  bot: BotRow,
  input: { nar: string; vad: string; namn?: string | undefined; runId?: string | null },
): Promise<CreateFollowupResult> {
  const now = app.clock.now();
  const time = followupTime(input.nar, now);
  if (!time.ok) return time;
  const task = input.vad.trim();
  const name = input.namn?.trim() || routineName(task);
  const out = await app.db.transaction(async (tx) => {
    await tx.select({ id: bots.id }).from(bots).where(eq(bots.id, bot.id)).for("update");
    // Done follow-ups are kept a while (their run refers to them), then cleared.
    await tx
      .delete(routines)
      .where(
        and(
          eq(routines.botId, bot.id),
          IS_FOLLOWUP,
          isNull(routines.nextRunAt),
          lt(routines.updatedAt, new Date(now.getTime() - DONE_KEPT_DAYS * 24 * 60 * 60_000)),
        ),
      );
    // Two retries of the same booking must not wake the bot twice. Only an
    // exact assignment at the same scheduled minute qualifies. A changed
    // article, new question or later check stays a separate assignment.
    const active = await tx.select().from(routines).where(pending(bot.id));
    const same = active.find(r => r.ownerId === bot.ownerId && r.status === "active" &&
      r.task === task && r.nextRunAt && Math.floor(r.nextRunAt.getTime() / 60_000) === Math.floor(time.at.getTime() / 60_000));
    if (same) return { row: same, created: false };
    if (active.length >= FOLLOWUP_MAX_PER_BOT) return null;
    const [row] = await tx
      .insert(routines)
      .values({
        botId: bot.id,
        ownerId: bot.ownerId,
        name,
        task,
        sourceText: input.nar.trim(),
        schedule: { kind: "once", at: iso(time.at) },
        anchorAt: now,
        nextRunAt: time.at,
        delivery: "thread",
        proposedByBot: true,
      })
      .returning();
    await logActivity(tx, {
      actorType: "bot",
      actorId: bot.id,
      type: "followup.created",
      objectType: "routine",
      objectId: row!.id,
      botId: bot.id,
      ownerId: bot.ownerId,
      payload: { name, dueAt: iso(time.at), ...(input.runId ? { runId: input.runId } : {}) },
    });
    return { row: row!, created: true };
  });
  if (!out) {
    return {
      ok: false,
      reason: `Du har redan ${FOLLOWUP_MAX_PER_BOT} bokade uppföljningar, vilket är taket. Ta bort en med cancel_followup först.`,
    };
  }
  if (out.created) app.realtime.toUser(bot.ownerId, { type: "followups.changed", botId: bot.id });
  return { ok: true, followup: toFollowup(out.row) };
}

/** A pending follow-up of this bot by id, or by name (case-insensitive) when exactly one matches. */
export async function findPendingFollowup(app: AppContext, botId: string, idOrName: string): Promise<RoutineRow | "ambiguous" | null> {
  const rows = await app.db.select().from(routines).where(pending(botId));
  const key = idOrName.trim();
  const byId = rows.find((r) => r.id === key);
  if (byId) return byId;
  const lower = key.toLocaleLowerCase("sv");
  const byName = rows.filter((r) => r.name.toLocaleLowerCase("sv") === lower);
  if (byName.length > 1) return "ambiguous";
  return byName[0] ?? null;
}

/** The owner's view: a pending follow-up of one of their bots. */
export async function loadOwnFollowup(app: AppContext, id: string, ownerId: string): Promise<RoutineRow | null> {
  const [row] = await app.db.select().from(routines).where(and(eq(routines.id, id), IS_FOLLOWUP, isNotNull(routines.nextRunAt)));
  return row && row.ownerId === ownerId ? row : null;
}

/**
 * Removes a pending follow-up (the bot with cancel_followup, or the owner in the app). False when it
 * has already started (the scheduler took it meanwhile): it runs, and is no longer pending.
 */
export async function removeFollowup(app: AppContext, row: RoutineRow, actor: "bot" | "user"): Promise<boolean> {
  const removed = await app.db.transaction(async (tx) => {
    const gone = await tx
      .delete(routines)
      .where(and(eq(routines.id, row.id), IS_FOLLOWUP, isNotNull(routines.nextRunAt)))
      .returning({ id: routines.id });
    if (!gone.length) return false;
    await logActivity(tx, {
      actorType: actor,
      actorId: actor === "bot" ? row.botId : row.ownerId,
      type: "followup.deleted",
      objectType: "routine",
      objectId: row.id,
      botId: row.botId,
      ownerId: row.ownerId,
      payload: { name: row.name, dueAt: row.nextRunAt ? iso(row.nextRunAt) : null },
    });
    return true;
  });
  app.realtime.toUser(row.ownerId, { type: "followups.changed", botId: row.botId });
  return removed;
}
