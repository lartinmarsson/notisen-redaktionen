import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, like, sql } from "drizzle-orm";
import { z } from "zod";
import { backgroundDelivery } from "../automation/background.js";
import type { RoutineRow } from "../automation/routines.js";
import { slackWatchTarget } from "../automation/slack-preflight.js";
import type { AppContext } from "../context.js";
import { bots, routines, users } from "../db/schema.js";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import { conflict } from "../lib/errors.js";
import { logActivity } from "../services/activity.js";
import { SocketModeTransport, type SlackEnvelope, type SlackTransport } from "./transport.js";

export const WatchInput = z.object({
  teamId: z.string().regex(/^T[A-Z0-9]{7,16}$/),
  appId: z.string().regex(/^A[A-Z0-9]{7,16}$/),
  appToken: z.string().min(30).max(500).regex(/^xapp-[A-Za-z0-9-]+$/),
}).strict();

export function watchTarget(row: RoutineRow) {
  if (!backgroundDelivery(row.delivery) || row.schedule.kind !== "interval" || row.skillId || row.important) return null;
  const target = slackWatchTarget(row.task);
  return target?.channel?.startsWith("C") ? { channel: target.channel, label: target.label } : null;
}

type Bound = { teamId: string; appId: string; channel: string };

// Never pass a Slack user's content, identity, links or attachments into the job.
// Only top-level posts are read by slack_read_channel. Relay's bot_message is essential.
export function messageTimestamp(env: SlackEnvelope, bound: Bound, now = Date.now()): string | null {
  const p = env.payload;
  if (env.type !== "events_api" || p.type !== "event_callback" ||
      p.team_id !== bound.teamId || p.api_app_id !== bound.appId) return null;
  const e = p.event as Record<string, unknown> | undefined;
  if (!e || e.type !== "message" || e.channel !== bound.channel || e.channel_type !== "channel" ||
      e.hidden || e.app_id === bound.appId ||
      (e.subtype !== undefined && e.subtype !== "bot_message" && e.subtype !== "file_share" && e.subtype !== "thread_broadcast") ||
      (e.thread_ts && e.thread_ts !== e.ts && e.subtype !== "thread_broadcast")) return null;
  if (typeof e.ts !== "string" || !/^\d{10}\.\d{6}$/.test(e.ts)) return null;
  const age = now - Number(e.ts) * 1000;
  return age >= -10_000 && age < 3600_000 ? e.ts : null;
}

type Live = {
  socket: SlackTransport;
  id: string;
  status: "connecting" | "connected" | "error";
  pending: string | null;
  flushing: boolean;
  timer?: NodeJS.Timeout;
};

/** Separate from the conversational Slack bridge: no chat:write, bot token,
 * answers, mentions, agent commands or ingestion of Slack message bodies.
 * The ordinary interval continues to reconcile missed or interrupted events. */
export class SlackWatches {
  private readonly live = new Map<string, Live>();
  private interval?: NodeJS.Timeout;
  private closing = false;
  private syncing: Promise<void> = Promise.resolve();

  constructor(private readonly ctx: AppContext) {}

  async init() {
    await this.sync();
    this.interval = setInterval(() => { void this.sync().catch(() => undefined); }, 15_000);
    this.interval.unref();
  }

  async shutdown() {
    this.closing = true;
    clearInterval(this.interval);
    await this.syncing;
    await Promise.all([...this.live.keys()].map(id => this.stop(id)));
  }

  view(row: RoutineRow) {
    const target = watchTarget(row);
    const live = this.live.get(row.id);
    const configured = !!row.slackWatchId && !!row.slackWatchTokenEnc;
    const status = !configured ? "off" : !target || row.status !== "active" ? "paused"
      : live?.id === row.slackWatchId ? live.status : "connecting";
    return { eligible: !!target, configured, connected: status === "connected", status,
      channel: target?.channel ?? null, label: target?.label ?? null,
      lastEventAt: row.slackWatchLastAt?.toISOString() ?? null };
  }

  async set(row: RoutineRow, input: z.infer<typeof WatchInput> | null) {
    const { db, config } = this.ctx;
    const updated = await db.transaction(async tx => {
      if (input) {
        // A Slack app with two open sockets would split events between them.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.appId}))`);
      }
      const [current] = await tx.select().from(routines).where(and(eq(routines.id, row.id),
        eq(routines.ownerId, row.ownerId), eq(routines.botId, row.botId))).for("update");
      if (!current || current.slackWatchId !== row.slackWatchId) throw conflict("Rutinen har ändrats. Öppna den igen.");
      const target = watchTarget(current);
      if (input) {
        if (!target || current.status !== "active" || current.task !== row.task)
          throw conflict("Välj en aktiv Slack-bevakning med kanal-id och tyst leverans.");
        const [other] = await tx.select({ id: routines.id }).from(routines)
          .where(like(routines.slackWatchId, input.appId + ":%")).limit(1);
        if (other && other.id !== row.id) throw conflict("Slack-appen används redan av en bevakning.");
        if (input.appToken.split("-")[2] !== input.appId) throw conflict("Nyckeln tillhör en annan Slack-app.");
      }
      const [saved] = await tx.update(routines).set({
        slackWatchId: input ? [input.appId, input.teamId, target!.channel, randomUUID()].join(":") : null,
        slackWatchTokenEnc: input ? encryptSecret(input.appToken, config.secretsKey) : null,
        slackWatchLastAt: null,
      }).where(eq(routines.id, current.id)).returning();
      await logActivity(tx, { actorType: "user", actorId: row.ownerId, botId: row.botId, ownerId: row.ownerId,
        type: "routine.updated", objectType: "routine", objectId: row.id, payload: { slackWatch: !!input } });
      return saved!;
    });
    await this.sync();
    return this.view(updated);
  }

  private async stop(id: string) {
    const record = this.live.get(id);
    if (!record) return;
    this.live.delete(id);
    clearTimeout(record.timer);
    await record.socket.stop();
  }

  sync() {
    const task = this.syncing.then(() => this.reload());
    this.syncing = task.catch(() => undefined);
    return task;
  }

  private async reload() {
    if (this.closing) return;
    const rows = await this.ctx.db.select({ row: routines }).from(routines)
      .innerJoin(bots, and(eq(bots.id, routines.botId), eq(bots.ownerId, routines.ownerId)))
      .innerJoin(users, eq(users.id, routines.ownerId))
      .where(and(isNotNull(routines.slackWatchId), isNotNull(routines.slackWatchTokenEnc),
        eq(routines.status, "active"), eq(bots.paused, false), eq(bots.archived, false), isNull(users.deactivatedAt)));
    const valid = rows.filter(({ row }) => watchTarget(row)?.channel === row.slackWatchId!.split(":")[2]);
    for (const [id, entry] of this.live) {
      if (!valid.some(({ row }) => row.id === id && row.slackWatchId === entry.id)) await this.stop(id);
    }
    for (const { row } of valid) {
      if (this.closing || this.live.has(row.id)) continue;
      const [appId, teamId, channel] = row.slackWatchId!.split(":");
      if (!appId || !teamId || !channel) continue;
      let token: string;
      try { token = decryptSecret(row.slackWatchTokenEnc!, this.ctx.config.secretsKey); }
      catch { continue; }
      const entry: Live = {
        id: row.slackWatchId!, status: "connecting", pending: null, flushing: false,
        socket: new SocketModeTransport(this.ctx.config.slack, token, {
          onStatus: status => { entry.status = status; },
          onEnvelope: env => {
            if (this.live.get(row.id) !== entry || this.closing) return;
            const ts = messageTimestamp(env, { appId, teamId, channel });
            if (!ts) return;
            if (!entry.pending || ts > entry.pending) entry.pending = ts;
            this.queue(row, entry, channel, 1500);
          },
        }),
      };
      this.live.set(row.id, entry);
      entry.socket.start();
    }
  }

  // A bounded batch with one high-water mark, not a trailing debounce:
  // even a continuous stream starts a read within the first window.
  private queue(row: RoutineRow, entry: Live, channel: string, delay: number) {
    if (entry.timer || entry.flushing || this.closing || this.live.get(row.id) !== entry) return;
    entry.timer = setTimeout(() => {
      delete entry.timer;
      void this.flush(row, entry, channel);
    }, delay);
    entry.timer.unref();
  }

  private async flush(row: RoutineRow, entry: Live, channel: string) {
    const ts = entry.pending;
    if (!ts || this.closing || this.live.get(row.id) !== entry) return;
    entry.pending = null;
    entry.flushing = true;
    let retry = true;
    try {
      const outcome = await this.ctx.routines.wakeSlack({
        routineId: row.id, botId: row.botId, ownerId: row.ownerId, bindingId: entry.id, channel, ts,
      });
      retry = outcome === "busy";
      if (!retry && outcome !== "ignored") {
        const at = new Date(Number(ts) * 1000);
        await this.ctx.db.update(routines).set({ slackWatchLastAt: sql`greatest(${routines.slackWatchLastAt}, ${at.toISOString()}::timestamptz)` })
          .where(and(eq(routines.id, row.id), eq(routines.slackWatchId, entry.id)));
      }
    } catch { /* No content in logs. The interval also catches up after a restart. */ }
    finally {
      entry.flushing = false;
      // An event may have arrived while wakeSlack was awaiting the database.
      if (retry && Date.now() - Number(ts) * 1000 < 900_000 && ts > (entry.pending ?? "")) entry.pending = ts;
      if (entry.pending) this.queue(row, entry, channel, retry ? 5000 : 1500);
    }
  }
}
