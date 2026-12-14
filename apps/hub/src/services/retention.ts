import { and, eq, gte, lt, sql } from "drizzle-orm";
import { stockholmParts } from "../automation/schedule.js";
import type { AppContext } from "../context.js";
import { events, slackEvents, triggerPolls, vaultUsage } from "../db/schema.js";
import { pruneTranscripts } from "../engine/transcripts.js";
import { stockholmDayStart } from "../proactive/worktime.js";
import { logActivity } from "./activity.js";

/**
 * The pure log tables retention applies to. Each is append-only in the database (migrations 0001 and 0030):
 * no UPDATE, no TRUNCATE, and DELETE only from this job (and, for trigger_polls and vault_usage, their foreign
 * keys' referential actions). Tables that hold history other rows point at (runs, messages, approvals,
 * notifications, webhook/board/connector trigger events, routine runs) are not logs and are kept. Slack's dedup
 * keys (slack_events) are not a log either: they go after a week (pruneSlackEvents).
 */
export const RETAINED_LOGS = ["events", "trigger_polls", "vault_usage"] as const;
export type RetainedLog = (typeof RETAINED_LOGS)[number];

export interface RetentionResult {
  months: number;
  cutoff: string;
  deleted: Record<RetainedLog, number>;
  total: number;
  summary: string;
}

/** Serialises the job across hub processes sharing one database. */
const RETENTION_LOCK = 0x52_45_54_4e; // "RETN"

const pad = (n: number) => String(n).padStart(2, "0");

/** Slack's duplicate deliveries come within minutes: a week of dedup keys (slack_events) is plenty. */
export const SLACK_EVENTS_RETENTION_MS = 7 * 24 * 3600 * 1000;

/** Screenshot retention deletes this many rows per statement, and at most SCREENSHOT_BATCHES statements per pass. */
export const SCREENSHOT_BATCH = 500;
const SCREENSHOT_BATCHES = 20;

/**
 * G-09 (milestone 9 step C): once a Stockholm day, rows older than ACTIVITY_RETENTION_MONTHS months are deleted
 * from the log tables, and one summary row ("rensade N poster äldre än …") is appended to the activity log.
 * ACTIVITY_RETENTION_MONTHS=0 keeps everything forever.
 */
export class RetentionService {
  constructor(private readonly app: AppContext) {}

  get months(): number {
    return this.app.config.activityRetentionMonths;
  }

  /** The scheduler's daily step: prunes unless retention is off or today's run is already logged. */
  async tick(): Promise<RetentionResult | null> {
    if (this.months <= 0) return null;
    return this.prune({ oncePerDay: true });
  }

  /**
   * Speed: replayed run transcripts (word-for-word tool results: mail, pages) older than TRANSCRIPT_RETENTION_HOURS
   * go on every scheduler pass. Not a log, so no summary row. Returns how many were deleted.
   */
  async pruneTranscripts(): Promise<number> {
    return pruneTranscripts(this.app.db, new Date(this.app.clock.now().getTime() - this.app.config.transcriptRetentionMs));
  }

  /**
   * Slack's dedup keys (slack_events) older than SLACK_EVENTS_RETENTION_MS go on every scheduler pass, like the
   * transcripts. Not a log (no summary row). Returns how many were deleted.
   */
  async pruneSlackEvents(): Promise<number> {
    const cutoff = new Date(this.app.clock.now().getTime() - SLACK_EVENTS_RETENTION_MS);
    return (await this.app.db.delete(slackEvents).where(lt(slackEvents.createdAt, cutoff)).returning({ key: slackEvents.key })).length;
  }

  /**
   * Browser screenshots (bytea) older than BROWSER_SCREENSHOT_RETENTION_DAYS go on every scheduler pass, in batches
   * of SCREENSHOT_BATCH (at most SCREENSHOT_BATCHES per pass, the rest next pass). Kept regardless of age: those of a
   * run that is still queued, running or parked (it may show them to the model when it resumes) and the one an open
   * card shows. Not a log (no summary row). Returns how many were deleted.
   */
  async pruneScreenshots(): Promise<number> {
    const days = this.app.config.browserScreenshotRetentionDays;
    if (days <= 0) return 0;
    const cutoff = new Date(this.app.clock.now().getTime() - days * 24 * 3600 * 1000);
    let total = 0;
    for (let i = 0; i < SCREENSHOT_BATCHES; i++) {
      const res = await this.app.db.execute(sql`
        delete from browser_screenshots where id in (
          select s.id from browser_screenshots s
          where s.created_at < ${cutoff.toISOString()}::timestamptz
            and not exists (
              select 1 from runs r where r.id = s.run_id and r.status in ('queued', 'running', 'waiting_approval')
            )
            and not exists (
              select 1 from approvals a where a.status = 'pending' and a.browser->>'screenshotId' = s.id::text
            )
          limit ${SCREENSHOT_BATCH}
        )`);
      const n = res.rowCount ?? 0;
      total += n;
      if (n < SCREENSHOT_BATCH) break;
    }
    return total;
  }

  async prune(opts: { oncePerDay?: boolean } = {}): Promise<RetentionResult | null> {
    const months = this.months;
    if (months <= 0) return null;
    const now = this.app.clock.now();
    return this.app.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${RETENTION_LOCK})`);
      if (opts.oncePerDay) {
        const [done] = await tx
          .select({ id: events.id })
          .from(events)
          .where(and(eq(events.type, "retention.pruned"), gte(events.createdAt, stockholmDayStart(now))))
          .limit(1);
        if (done) return null;
      }
      const res = await tx.execute(sql`select to_json(${now.toISOString()}::timestamptz - make_interval(months => ${months}))#>>'{}' as cutoff`);
      const cutoffText = (res.rows[0] as { cutoff: string }).cutoff;
      const cutoff = new Date(cutoffText);
      // Only inside this transaction: the database lets the job delete rows created before this instant.
      await tx.execute(sql`select set_config('redaktionen.retention_before', ${cutoff.toISOString()}, true)`);
      const deleted: Record<RetainedLog, number> = {
        events: (await tx.delete(events).where(lt(events.createdAt, cutoff)).returning({ id: events.id })).length,
        trigger_polls: (await tx.delete(triggerPolls).where(lt(triggerPolls.createdAt, cutoff)).returning({ id: triggerPolls.id })).length,
        vault_usage: (await tx.delete(vaultUsage).where(lt(vaultUsage.createdAt, cutoff)).returning({ id: vaultUsage.id })).length,
      };
      await tx.execute(sql`select set_config('redaktionen.retention_before', '', true)`);
      const total = deleted.events + deleted.trigger_polls + deleted.vault_usage;
      const p = stockholmParts(cutoff);
      const day = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
      const summary = `rensade ${total} ${total === 1 ? "post" : "poster"} äldre än ${day}`;
      const result: RetentionResult = { months, cutoff: cutoff.toISOString(), deleted, total, summary };
      await logActivity(tx, { actorType: "system", type: "retention.pruned", objectType: "retention", payload: { ...result } });
      return result;
    });
  }
}
