import {
  MANDATORY_NOTIFICATION_KINDS,
  type Notification,
  type NotificationKind,
  NotificationKindSchema,
  type NotificationKindToggles,
  type NotificationLink,
  type NotificationSettings,
  type NotificationsQuery,
  type UpdateNotificationSettingsRequest,
} from "@redaktionen/shared";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { bots, notifications, users } from "../db/schema.js";
import { badRequest } from "../lib/errors.js";
import { iso } from "../lib/time.js";
import { logActivity } from "../services/activity.js";
import type { BotRow, UserRow } from "../services/serialize.js";
import { inWorkHours, nextWorkStart, workHoursOf } from "./worktime.js";

export type NotificationRow = typeof notifications.$inferSelect;

/**
 * Where a delivered notification goes. The app's own channel (realtime) is always there; push to
 * a phone can be added later as another channel without touching the rest (N-01).
 */
export interface NotificationChannel {
  readonly name: string;
  deliver(userId: string, notification: Notification, unreadCount: number): Promise<void> | void;
}

class InAppChannel implements NotificationChannel {
  readonly name = "app";
  constructor(private readonly app: AppContext) {}
  deliver(userId: string, notification: Notification, unreadCount: number): void {
    this.app.realtime.toUser(userId, { type: "notification.created", notification, unreadCount });
  }
}

const MANDATORY = new Set<NotificationKind>(MANDATORY_NOTIFICATION_KINDS);
/** Delivered at once, also outside working hours, like an urgent one. */
const ALWAYS_NOW = new Set<NotificationKind>(["approval"]);

export interface NotifyInput {
  userId: string;
  kind: NotificationKind;
  botId?: string | null;
  title: string;
  body: string;
  link?: NotificationLink | null;
  /** An urgent suggestion: delivered outside working hours too (P-10). */
  urgent?: boolean;
}

/**
 * In-app notifications (N-01, N-02, P-10). Each person chooses which kinds notify them, also per
 * bot; approvals and errors always do. Outside the person's working hours a notification is held
 * and delivered when they start (release()), unless it is urgent or an approval.
 */
export class NotificationService {
  private readonly channels: NotificationChannel[];

  constructor(private readonly app: AppContext) {
    this.channels = [new InAppChannel(app)];
  }

  /** Adds a delivery channel (e.g. push later). */
  addChannel(channel: NotificationChannel): void {
    this.channels.push(channel);
  }

  private now(): Date {
    return this.app.clock.now();
  }

  /** Whether `kind` notifies this person about this bot. */
  wants(kind: NotificationKind, user: Pick<UserRow, "notificationKinds">, bot: Pick<BotRow, "notificationKinds" | "notifications"> | null): boolean {
    if (MANDATORY.has(kind)) return true;
    const own = bot?.notificationKinds?.[kind];
    if (own !== undefined) return own;
    if (bot && !bot.notifications) return false;
    return user.notificationKinds?.[kind] ?? true;
  }

  /** Creates (and delivers, or holds) a notification; null when the person turned the kind off. */
  async notify(input: NotifyInput): Promise<NotificationRow | null> {
    const { db } = this.app;
    const [user] = await db.select().from(users).where(eq(users.id, input.userId));
    // M7: a deactivated person cannot read them; nothing is stored for them.
    if (!user || user.deactivatedAt) return null;
    const [bot] = input.botId ? await db.select().from(bots).where(eq(bots.id, input.botId)) : [];
    if (!this.wants(input.kind, user, bot ?? null)) return null;
    const now = this.now();
    // An approval card (also ask_owner's question) expires: its notice is never held until the next working day.
    const deliver = !!input.urgent || ALWAYS_NOW.has(input.kind) || inWorkHours(now, workHoursOf(user));
    const [row] = await db
      .insert(notifications)
      .values({
        userId: user.id,
        botId: bot?.id ?? null,
        kind: input.kind,
        title: input.title.slice(0, 300),
        body: input.body.slice(0, 2000),
        linkType: input.link?.type ?? null,
        linkId: input.link?.id ?? null,
        urgent: !!input.urgent,
        deliveredAt: deliver ? now : null,
      })
      .returning();
    if (deliver) await this.send([row!]);
    return row!;
  }

  /** Held notifications of people now inside their working hours are delivered (scheduler). */
  async release(): Promise<number> {
    const { db } = this.app;
    const waiting = await db
      .selectDistinct({ userId: notifications.userId, workHours: users.workHours })
      .from(notifications)
      .innerJoin(users, eq(users.id, notifications.userId))
      .where(isNull(notifications.deliveredAt));
    const now = this.now();
    let n = 0;
    for (const u of waiting) {
      if (!inWorkHours(now, workHoursOf(u))) continue;
      const rows = await db
        .update(notifications)
        .set({ deliveredAt: now })
        .where(and(eq(notifications.userId, u.userId), isNull(notifications.deliveredAt)))
        .returning();
      rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      await this.send(rows);
      n += rows.length;
    }
    return n;
  }

  private async send(rows: NotificationRow[]): Promise<void> {
    if (rows.length === 0) return;
    const views = await this.views(rows);
    const unread = await this.unreadCount(rows[0]!.userId);
    for (const v of views) {
      for (const ch of this.channels) {
        try {
          await ch.deliver(rows[0]!.userId, v, unread);
        } catch (err) {
          console.error(`notification channel ${ch.name} failed`, err);
        }
      }
    }
  }

  // ------------------------------------------------------------------ reading

  async views(rows: NotificationRow[]): Promise<Notification[]> {
    const botIds = [...new Set(rows.map((r) => r.botId).filter((id): id is string => !!id))];
    const names = botIds.length ? await this.app.db.select({ id: bots.id, name: bots.name }).from(bots).where(inArray(bots.id, botIds)) : [];
    const byId = new Map(names.map((b) => [b.id, b.name]));
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      botId: r.botId,
      botName: r.botId ? (byId.get(r.botId) ?? null) : null,
      title: r.title,
      body: r.body,
      link: r.linkType && r.linkId ? ({ type: r.linkType, id: r.linkId } as NotificationLink) : null,
      urgent: r.urgent,
      read: r.readAt !== null,
      createdAt: iso(r.createdAt),
      deliveredAt: iso(r.deliveredAt ?? r.createdAt),
    }));
  }

  async list(user: UserRow, q: NotificationsQuery): Promise<{ notifications: Notification[]; unreadCount: number; nextBefore: string | null }> {
    const rows = await this.app.db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, user.id),
          isNotNull(notifications.deliveredAt),
          q.unread === "true" ? isNull(notifications.readAt) : q.unread === "false" ? isNotNull(notifications.readAt) : undefined,
          q.before ? lt(notifications.deliveredAt, new Date(q.before)) : undefined,
        ),
      )
      .orderBy(desc(notifications.deliveredAt), desc(notifications.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      notifications: await this.views(page),
      unreadCount: await this.unreadCount(user.id),
      nextBefore: rows.length > q.limit && last?.deliveredAt ? iso(last.deliveredAt) : null,
    };
  }

  async unreadCount(userId: string): Promise<number> {
    const [row] = await this.app.db
      .select({ n: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNotNull(notifications.deliveredAt), isNull(notifications.readAt)));
    return Number(row?.n ?? 0);
  }

  async markRead(user: UserRow, ids: string[] | undefined): Promise<number> {
    await this.app.db
      .update(notifications)
      .set({ readAt: this.now() })
      .where(
        and(
          eq(notifications.userId, user.id),
          isNotNull(notifications.deliveredAt),
          isNull(notifications.readAt),
          ids ? (ids.length ? inArray(notifications.id, ids) : sql`false`) : undefined,
        ),
      );
    const unreadCount = await this.unreadCount(user.id);
    this.app.realtime.toUser(user.id, { type: "notification.read", ids: ids ?? null, unreadCount });
    return unreadCount;
  }

  // ------------------------------------------------------------------ settings

  async settings(user: UserRow): Promise<NotificationSettings> {
    const ownBots = await this.app.db
      .select({ id: bots.id, name: bots.name, kinds: bots.notificationKinds, notifications: bots.notifications })
      .from(bots)
      .where(and(eq(bots.ownerId, user.id), eq(bots.archived, false)))
      .orderBy(asc(bots.createdAt));
    const kinds = Object.fromEntries(
      NotificationKindSchema.options.map((k) => [k, MANDATORY.has(k) ? true : (user.notificationKinds?.[k] ?? true)]),
    ) as Record<NotificationKind, boolean>;
    const wh = workHoursOf(user);
    const nextBriefAt = user.briefEnabled ? (user.briefNextAt ?? nextWorkDayAt(this.now(), wh.days, user.briefTime)) : null;
    return {
      workHours: wh,
      kinds,
      mandatoryKinds: [...MANDATORY],
      bots: ownBots.map((b) => ({ botId: b.id, botName: b.name, kinds: b.kinds ?? {} })),
      brief: { enabled: user.briefEnabled, time: user.briefTime, nextBriefAt: nextBriefAt ? iso(nextBriefAt) : null },
    };
  }

  async updateSettings(user: UserRow, input: UpdateNotificationSettingsRequest): Promise<NotificationSettings> {
    if (input.kinds) assertToggles(input.kinds);
    const briefChanged = input.brief !== undefined || input.workHours !== undefined;
    const [updated] = await this.app.db
      .update(users)
      .set({
        ...(input.workHours ? { workHours: { ...input.workHours, days: [...new Set(input.workHours.days)].sort() } } : {}),
        ...(input.kinds ? { notificationKinds: { ...(user.notificationKinds ?? {}), ...input.kinds } } : {}),
        ...(input.brief?.enabled !== undefined ? { briefEnabled: input.brief.enabled } : {}),
        ...(input.brief?.time !== undefined ? { briefTime: input.brief.time } : {}),
        // The brief's next time is worked out again by the scheduler.
        ...(briefChanged ? { briefNextAt: null } : {}),
      })
      .where(eq(users.id, user.id))
      .returning();
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type: "notification.settings_updated",
      objectType: "user",
      objectId: user.id,
      ownerId: user.id,
      payload: { fields: Object.keys(input) },
    });
    const settings = await this.settings(updated!);
    this.app.realtime.toUser(user.id, { type: "notification_settings.updated", settings });
    return settings;
  }

  async setBotKinds(user: UserRow, bot: BotRow, kinds: NotificationKindToggles): Promise<NotificationSettings> {
    assertToggles(kinds);
    await this.app.db.update(bots).set({ notificationKinds: kinds }).where(eq(bots.id, bot.id));
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type: "notification.settings_updated",
      objectType: "bot",
      objectId: bot.id,
      botId: bot.id,
      ownerId: user.id,
      payload: { kinds: Object.keys(kinds) },
    });
    const settings = await this.settings(user);
    this.app.realtime.toUser(user.id, { type: "notification_settings.updated", settings });
    return settings;
  }
}

function assertToggles(kinds: NotificationKindToggles): void {
  const off = Object.entries(kinds).filter(([k, v]) => v === false && MANDATORY.has(k as NotificationKind));
  if (off.length) {
    throw badRequest("Notiser om godkännanden och fel går inte att stänga av.");
  }
}

/** The next time `time` happens on one of `days` (Swedish time), after `now`. */
export function nextWorkDayAt(now: Date, days: number[], time: string): Date {
  return nextWorkStart(now, { days, from: time, to: "23:59" });
}
