import type { InboxItem, RealtimeEvent, SetSubstituteRequest, Substitute, SubstituteApproval, SubstituteFor } from "@redaktionen/shared";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { stockholmTime } from "../automation/schedule.js";
import type { AppContext } from "../context.js";
import { approvals, approvalSubstitutes, bots, users } from "../db/schema.js";
import { AppError, badRequest, notFound } from "../lib/errors.js";
import { iso, isoOrNull } from "../lib/time.js";
import { logActivity } from "../services/activity.js";
import { isUniqueViolation, loadOwnedBot } from "../services/bots.js";
import { type ApprovalRow, toApproval, type UserRow } from "../services/serialize.js";

export type SubstituteRow = typeof approvalSubstitutes.$inferSelect;

/** Personal memory and model settings are never sent to or decided by a substitute. */
const OWNER_ONLY_TOOLS = new Set(["remember", "forget", "configure_models"]);

/**
 * G-04 (milestone 8 step A): an owner names a substitute who may decide their approval cards — for all their bots
 * or one bot, always or between two days (Europe/Stockholm). A bot's own row replaces the general one for that bot.
 *
 * While it applies, a card goes to both: the owner gets it as always, the substitute as
 * `substitute_approval.updated`, a notification and an inbox item marked "som ersättare för …". Whoever decides
 * first wins (the decision is one conditional update). The tool still runs with the owner's tools and connections
 * (S-05): the substitute only decides, and never with "Tillåt alltid" (rules stay the owner's).
 *
 * Never for a substitute: browser and vault cards (they show the owner's logged-in pages and logins) and memory
 * cards (the owner's own memory). Permission requests between owners (ask-access, POST /exchanges/:id/permission)
 * and Slack's buttons stay with the owner. A deactivated substitute stops being one (the rows are removed).
 */
export class SubstituteService {
  constructor(private readonly app: AppContext) {
    app.realtime.observe((userId, event) => this.observe(userId, event));
  }

  private now(): Date {
    return this.app.clock.now();
  }

  // ------------------------------------------------------------------ who substitutes for a card

  /** Whether a row applies at `now` (its period; the substitute's activity is checked by the caller). */
  applies(row: Pick<SubstituteRow, "startsAt" | "endsAt">, now = this.now()): boolean {
    return (!row.startsAt || now >= row.startsAt) && (!row.endsAt || now < row.endsAt);
  }

  /** The row that governs (owner, bot): the bot's own row, else the general one. Whether it applies is separate. */
  private governing(rows: SubstituteRow[], botId: string): SubstituteRow | null {
    return rows.find((r) => r.botId === botId) ?? rows.find((r) => r.botId === null) ?? null;
  }

  /** Applies to the inbox, real-time events, notifications and individual decisions. */
  eligible(a: Pick<ApprovalRow, "browser" | "tool">): boolean {
    return !a.browser && !OWNER_ONLY_TOOLS.has(a.tool);
  }

  /** The person who substitutes for the owner of this bot right now (active, in period), or null. */
  async effectiveFor(ownerId: string, botId: string): Promise<string | null> {
    const rows = await this.app.db.select().from(approvalSubstitutes).where(eq(approvalSubstitutes.ownerId, ownerId));
    const row = this.governing(rows, botId);
    if (!row || !this.applies(row)) return null;
    const [sub] = await this.app.db.select({ deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, row.substituteId));
    return sub && !sub.deactivatedAt ? row.substituteId : null;
  }

  /** May `user` see and decide this pending card as the owner's substitute now? */
  async canDecide(user: UserRow, a: ApprovalRow): Promise<boolean> {
    return a.status === "pending" && (await this.substitutesFor(user, a));
  }

  /**
   * Is `user` the owner's substitute for this card's bot now (an eligible card, whatever its status)? A decision
   * that loses the race against the owner's (or comes after it) is then told "already decided" (409), as the
   * owner would be, instead of "not found".
   */
  async substitutesFor(user: UserRow, a: ApprovalRow): Promise<boolean> {
    if (a.ownerId === user.id || !this.eligible(a)) return false;
    return (await this.effectiveFor(a.ownerId, a.botId)) === user.id;
  }

  private async substituteFor(a: Pick<ApprovalRow, "ownerId" | "botId">): Promise<SubstituteFor> {
    const [row] = await this.app.db
      .select({ ownerName: users.name, botName: bots.name })
      .from(bots)
      .innerJoin(users, eq(users.id, a.ownerId))
      .where(eq(bots.id, a.botId));
    return { ownerId: a.ownerId, ownerName: row?.ownerName ?? "okänd", botName: row?.botName ?? "okänd bot" };
  }

  private async item(a: ApprovalRow): Promise<SubstituteApproval> {
    return { approval: toApproval(a), substituteFor: await this.substituteFor(a) };
  }

  /** The pending cards `user` may decide as a substitute now, oldest first. */
  async pendingFor(user: UserRow): Promise<ApprovalRow[]> {
    const { db } = this.app;
    const mine = await db.select().from(approvalSubstitutes).where(eq(approvalSubstitutes.substituteId, user.id));
    const ownerIds = [...new Set(mine.map((r) => r.ownerId))];
    if (ownerIds.length === 0) return [];
    // Every row of those owners: a bot's own row (naming someone else) beats the general row naming you.
    const rows = await db.select().from(approvalSubstitutes).where(inArray(approvalSubstitutes.ownerId, ownerIds));
    const cards = await db
      .select()
      .from(approvals)
      .where(and(inArray(approvals.ownerId, ownerIds), eq(approvals.status, "pending")))
      .orderBy(approvals.createdAt);
    const now = this.now();
    return cards.filter((a) => {
      if (!this.eligible(a)) return false;
      const row = this.governing(
        rows.filter((r) => r.ownerId === a.ownerId),
        a.botId,
      );
      return !!row && row.substituteId === user.id && this.applies(row, now);
    });
  }

  /** GET /substitutes/approvals. */
  async list(user: UserRow, status: "pending" | "decided"): Promise<SubstituteApproval[]> {
    const rows =
      status === "pending"
        ? (await this.pendingFor(user)).reverse()
        : await this.app.db
            .select()
            .from(approvals)
            .where(and(eq(approvals.decidedBy, user.id), eq(approvals.decidedAsSubstitute, true)))
            .orderBy(desc(approvals.decidedAt))
            .limit(100);
    return Promise.all(rows.map((a) => this.item(a)));
  }

  /** "Väntar på dig": the cards you may decide as a substitute. */
  async inboxItems(user: UserRow): Promise<InboxItem[]> {
    const out: InboxItem[] = [];
    for (const a of await this.pendingFor(user)) {
      out.push({ kind: "approval", approval: toApproval(a), asker: null, group: null, substituteFor: await this.substituteFor(a) });
    }
    return out;
  }

  /**
   * Follows the owner's card events: a created card notifies the substitute; created and resolved cards reach the
   * substitute as substitute_approval.updated (which also recounts their inbox).
   */
  private observe(userId: string, event: RealtimeEvent): void {
    if (event.type !== "approval.created" && event.type !== "approval.resolved") return;
    void this.forward(userId, event.type, event.approval.id).catch((err) => console.error("substitute forward failed", err));
  }

  private async forward(userId: string, type: "approval.created" | "approval.resolved", approvalId: string): Promise<void> {
    const [a] = await this.app.db.select().from(approvals).where(eq(approvals.id, approvalId));
    // Only the owner's copy of the event counts (nothing else is sent these events, but be sure).
    if (!a || a.ownerId !== userId || !this.eligible(a)) return;
    const targets = new Set<string>();
    const current = await this.effectiveFor(a.ownerId, a.botId);
    if (current) targets.add(current);
    // A decided card also reaches the substitute who decided it (their list of decided cards).
    if (a.decidedAsSubstitute && a.decidedBy) targets.add(a.decidedBy);
    if (targets.size === 0) return;
    const item = await this.item(a);
    for (const id of targets) this.app.realtime.toUser(id, { type: "substitute_approval.updated", item });
    if (type === "approval.created" && current) {
      await this.app.notifications.notify({
        userId: current,
        kind: "approval",
        botId: a.botId,
        title: `Som ersättare för ${item.substituteFor.ownerName}: ${item.substituteFor.botName} väntar på godkännande`,
        body: a.summary.split("\n")[0]!.slice(0, 300),
        link: { type: "approval", id: a.id },
      });
    }
  }

  // ------------------------------------------------------------------ the owner's settings

  async view(row: SubstituteRow): Promise<Substitute> {
    const ids = [row.ownerId, row.substituteId];
    const people = await this.app.db
      .select({ id: users.id, name: users.name, deactivatedAt: users.deactivatedAt })
      .from(users)
      .where(inArray(users.id, ids));
    const byId = new Map(people.map((p) => [p.id, p]));
    const [bot] = row.botId ? await this.app.db.select({ name: bots.name }).from(bots).where(eq(bots.id, row.botId)) : [];
    const sub = byId.get(row.substituteId);
    return {
      id: row.id,
      ownerId: row.ownerId,
      ownerName: byId.get(row.ownerId)?.name ?? "okänd",
      botId: row.botId,
      botName: bot?.name ?? null,
      substituteId: row.substituteId,
      substituteName: sub?.name ?? "okänd",
      from: row.fromDay,
      to: row.toDay,
      startsAt: isoOrNull(row.startsAt),
      endsAt: isoOrNull(row.endsAt),
      activeNow: this.applies(row) && !!sub && !sub.deactivatedAt,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  /** GET /substitutes. */
  async listFor(user: UserRow): Promise<{ mine: Substitute[]; forMe: Substitute[] }> {
    const { db } = this.app;
    const [mine, forMe] = await Promise.all([
      db.select().from(approvalSubstitutes).where(eq(approvalSubstitutes.ownerId, user.id)).orderBy(approvalSubstitutes.createdAt),
      db.select().from(approvalSubstitutes).where(eq(approvalSubstitutes.substituteId, user.id)).orderBy(approvalSubstitutes.createdAt),
    ]);
    return { mine: await Promise.all(mine.map((r) => this.view(r))), forMe: await Promise.all(forMe.map((r) => this.view(r))) };
  }

  private async publish(row: SubstituteRow): Promise<Substitute> {
    const substitute = await this.view(row);
    for (const id of new Set([row.ownerId, row.substituteId])) this.app.realtime.toUser(id, { type: "substitute.updated", substitute });
    return substitute;
  }

  private publishDeleted(row: SubstituteRow): void {
    for (const id of new Set([row.ownerId, row.substituteId])) {
      this.app.realtime.toUser(id, { type: "substitute.deleted", substituteId: row.id, ownerId: row.ownerId });
    }
  }

  /** PUT /substitutes: sets the substitute for all the owner's bots (botId null) or one bot. */
  async set(user: UserRow, input: SetSubstituteRequest): Promise<Substitute> {
    const { db } = this.app;
    if (input.substituteId === user.id) throw badRequest("Du kan inte vara din egen ersättare.");
    const [sub] = await db.select().from(users).where(eq(users.id, input.substituteId));
    if (!sub) throw notFound("Personen");
    if (sub.deactivatedAt) throw badRequest(`${sub.name} är avstängd och kan inte vara ersättare.`);
    if (input.botId) await loadOwnedBot(db, input.botId, user);
    const from = input.from ?? null;
    const to = input.to ?? null;
    const startsAt = from ? dayStart(from) : null;
    const endsAt = to ? dayStart(to, 1) : null;
    if (startsAt && endsAt && endsAt <= startsAt) throw badRequest("Slutdagen kan inte vara före startdagen.");

    const scope = input.botId ? eq(approvalSubstitutes.botId, input.botId) : isNull(approvalSubstitutes.botId);
    let replaced: SubstituteRow | null = null;
    let row: SubstituteRow;
    try {
      row = await db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(approvalSubstitutes)
          .where(and(eq(approvalSubstitutes.ownerId, user.id), scope))
          .for("update");
        const values = { substituteId: input.substituteId, fromDay: from, toDay: to, startsAt, endsAt, updatedAt: new Date() };
        if (current && current.substituteId === input.substituteId) {
          const [updated] = await tx.update(approvalSubstitutes).set(values).where(eq(approvalSubstitutes.id, current.id)).returning();
          return updated!;
        }
        // Another person: a new row, so the one who stops being the substitute is told it was removed.
        if (current) {
          await tx.delete(approvalSubstitutes).where(eq(approvalSubstitutes.id, current.id));
          replaced = current;
        }
        const [created] = await tx
          .insert(approvalSubstitutes)
          .values({ ownerId: user.id, botId: input.botId, ...values })
          .returning();
        return created!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, "conflict", "Ersättaren ändrades samtidigt. Försök igen.");
      throw err;
    }
    const prior = replaced as SubstituteRow | null;
    if (prior) this.publishDeleted(prior);
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type: "substitute.set",
      objectType: "substitute",
      objectId: row.id,
      botId: row.botId,
      ownerId: user.id,
      payload: { substituteId: row.substituteId, botId: row.botId, from, to, replacedSubstituteId: prior?.substituteId ?? null },
    });
    return this.publish(row);
  }

  /** DELETE /substitutes/:id (the owner). */
  async remove(user: UserRow, id: string): Promise<void> {
    const { db } = this.app;
    const [row] = await db
      .delete(approvalSubstitutes)
      .where(and(eq(approvalSubstitutes.id, id), eq(approvalSubstitutes.ownerId, user.id)))
      .returning();
    if (!row) throw notFound("Ersättaren");
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type: "substitute.removed",
      objectType: "substitute",
      objectId: row.id,
      botId: row.botId,
      ownerId: user.id,
      payload: { substituteId: row.substituteId, botId: row.botId },
    });
    this.publishDeleted(row);
  }

  /** A deactivated person stops being anyone's substitute (rows removed; the owners are told). */
  async endForDeactivated(userId: string): Promise<number> {
    const rows = await this.app.db.delete(approvalSubstitutes).where(eq(approvalSubstitutes.substituteId, userId)).returning();
    for (const row of rows) {
      await logActivity(this.app.db, {
        actorType: "system",
        type: "substitute.ended",
        objectType: "substitute",
        objectId: row.id,
        botId: row.botId,
        ownerId: row.ownerId,
        payload: { substituteId: row.substituteId, botId: row.botId, reason: "substitute_deactivated" },
      });
      this.publishDeleted(row);
    }
    return rows.length;
  }

  /** A bot moved to a new owner: its own substitute (chosen by the old owner) goes. */
  async endForBot(botId: string): Promise<number> {
    const rows = await this.app.db.delete(approvalSubstitutes).where(eq(approvalSubstitutes.botId, botId)).returning();
    for (const row of rows) {
      await logActivity(this.app.db, {
        actorType: "system",
        type: "substitute.ended",
        objectType: "substitute",
        objectId: row.id,
        botId: row.botId,
        ownerId: row.ownerId,
        payload: { substituteId: row.substituteId, botId: row.botId, reason: "bot_transferred" },
      });
      this.publishDeleted(row);
    }
    return rows.length;
  }
}

/** 00:00 in Stockholm on the day (YYYY-MM-DD), plus `addDays` days. */
function dayStart(day: string, addDays = 0): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const base = new Date(Date.UTC(y, m - 1, d));
  if (base.getUTCFullYear() !== y || base.getUTCMonth() !== m - 1 || base.getUTCDate() !== d) throw badRequest(`Ogiltigt datum: ${day}.`);
  const date = new Date(Date.UTC(y, m - 1, d + addDays));
  return stockholmTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), 0, 0);
}
