import type { AskAccess, AskEntry, AskEntryRule, AskEntrySubject, AskPolicy } from "@redaktionen/shared";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { botAskEntries, bots, users } from "../db/schema.js";
import { badRequest, notFound } from "../lib/errors.js";
import { iso } from "../lib/time.js";
import { logActivity } from "../services/activity.js";
import type { AskEntryRow, BotRow, UserRow } from "../services/serialize.js";

/**
 * Who among colleagues' bots may ask a bot (S-03). Only the owner changes this, through the API;
 * no tool touches it, so a bot can never change it itself (L-08). The owner's own bots may always ask.
 */

/** The entry that applies to the asking bot: an entry for the bot wins over one for its owner. */
export async function askEntryFor(db: DbOrTx, targetBotId: string, asker: BotRow): Promise<AskEntryRow | null> {
  const rows = await db.select().from(botAskEntries).where(eq(botAskEntries.botId, targetBotId));
  return rows.find((r) => r.subjectBotId === asker.id) ?? rows.find((r) => r.subjectUserId === asker.ownerId) ?? null;
}

/**
 * The owner's list. M7: entries for a deactivated person (or a deactivated person's bot) are hidden while they
 * are deactivated; the entries are kept and show again when the person is reactivated.
 */
export async function askAccess(db: DbOrTx, bot: BotRow): Promise<AskAccess> {
  const rows = await db.select().from(botAskEntries).where(eq(botAskEntries.botId, bot.id)).orderBy(asc(botAskEntries.createdAt));
  const inactive = new Set(
    (
      await db
        .select({ id: users.id })
        .from(users)
        .where(isNotNull(users.deactivatedAt))
    ).map((u) => u.id),
  );
  const botOwners = new Map(
    (
      await db
        .select({ id: bots.id, ownerId: bots.ownerId })
        .from(bots)
        .where(
          inArray(
            bots.id,
            rows.map((r) => r.subjectBotId).filter((x): x is string => !!x),
          ),
        )
    ).map((b) => [b.id, b.ownerId]),
  );
  const visible = inactive.size
    ? rows.filter((r) => !(r.subjectUserId && inactive.has(r.subjectUserId)) && !(r.subjectBotId && inactive.has(botOwners.get(r.subjectBotId) ?? "")))
    : rows;
  return { policy: bot.askPolicy, entries: await toEntries(db, visible) };
}

async function toEntries(db: DbOrTx, rows: AskEntryRow[]): Promise<AskEntry[]> {
  const botIds = rows.map((r) => r.subjectBotId).filter((x): x is string => !!x);
  const userIds = rows.map((r) => r.subjectUserId).filter((x): x is string => !!x);
  const botRows = botIds.length
    ? await db
        .select({ id: bots.id, name: bots.name, ownerName: users.name })
        .from(bots)
        .innerJoin(users, eq(users.id, bots.ownerId))
        .where(inArray(bots.id, botIds))
    : [];
  const userRows = userIds.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : [];
  const botMap = new Map(botRows.map((b) => [b.id, b]));
  const userMap = new Map(userRows.map((u) => [u.id, u]));
  return rows.map((r) => {
    const b = r.subjectBotId ? botMap.get(r.subjectBotId) : undefined;
    const u = r.subjectUserId ? userMap.get(r.subjectUserId) : undefined;
    return {
      id: r.id,
      subject: r.subjectBotId ? { type: "bot" as const, botId: r.subjectBotId } : { type: "user" as const, userId: r.subjectUserId! },
      subjectName: b?.name ?? u?.name ?? "Okänd",
      ownerName: b?.ownerName ?? u?.name ?? "Okänd",
      rule: r.rule,
      createdAt: iso(r.createdAt),
      updatedAt: iso(r.updatedAt),
    };
  });
}

async function logChange(ctx: AppContext, user: UserRow, bot: BotRow, payload: Record<string, unknown>): Promise<void> {
  await logActivity(ctx.db, {
    actorType: "user",
    actorId: user.id,
    type: "bot.ask_access_changed",
    objectType: "bot",
    objectId: bot.id,
    botId: bot.id,
    ownerId: bot.ownerId,
    payload,
  });
}

export async function setAskPolicy(ctx: AppContext, user: UserRow, bot: BotRow, policy: AskPolicy): Promise<BotRow> {
  const [row] = await ctx.db.update(bots).set({ askPolicy: policy, updatedAt: new Date() }).where(eq(bots.id, bot.id)).returning();
  await logChange(ctx, user, bot, { change: "policy", policy });
  return row!;
}

/** Creates the entry for the subject, or changes its rule if there already is one. */
export async function saveAskEntry(
  ctx: AppContext,
  user: UserRow,
  bot: BotRow,
  subject: AskEntrySubject,
  rule: AskEntryRule,
): Promise<AskEntryRow> {
  const { db } = ctx;
  if (subject.type === "bot") {
    const [other] = await db.select().from(bots).where(eq(bots.id, subject.botId));
    if (!other) throw badRequest("Boten finns inte.");
    const [owner] = await db.select({ deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, other.ownerId));
    if (owner?.deactivatedAt) throw badRequest("Botens ägare är avstängd i Redaktionen.");
    if (other.ownerId === bot.ownerId) throw badRequest("Dina egna bots får alltid fråga varandra; de behöver ingen post i listan.");
  } else {
    const [other] = await db.select().from(users).where(eq(users.id, subject.userId));
    if (!other) throw badRequest("Personen finns inte.");
    if (other.deactivatedAt) throw badRequest("Personen är avstängd i Redaktionen.");
    if (other.id === bot.ownerId) throw badRequest("Dina egna bots får alltid fråga varandra; de behöver ingen post i listan.");
  }
  const now = new Date();
  const [row] =
    subject.type === "bot"
      ? await db
          .insert(botAskEntries)
          .values({ botId: bot.id, subjectBotId: subject.botId, rule, createdBy: user.id })
          .onConflictDoUpdate({
            target: [botAskEntries.botId, botAskEntries.subjectBotId],
            targetWhere: isNotNull(botAskEntries.subjectBotId),
            set: { rule, updatedAt: now },
          })
          .returning()
      : await db
          .insert(botAskEntries)
          .values({ botId: bot.id, subjectUserId: subject.userId, rule, createdBy: user.id })
          .onConflictDoUpdate({
            target: [botAskEntries.botId, botAskEntries.subjectUserId],
            targetWhere: isNotNull(botAskEntries.subjectUserId),
            set: { rule, updatedAt: now },
          })
          .returning();
  await logChange(ctx, user, bot, {
    change: "entry_saved",
    entryId: row!.id,
    subjectType: subject.type,
    ...(subject.type === "bot" ? { subjectBotId: subject.botId } : { subjectUserId: subject.userId }),
    rule,
  });
  return row!;
}

async function loadEntry(db: DbOrTx, bot: BotRow, entryId: string): Promise<AskEntryRow> {
  const [row] = await db.select().from(botAskEntries).where(and(eq(botAskEntries.id, entryId), eq(botAskEntries.botId, bot.id)));
  if (!row) throw notFound("Posten");
  return row;
}

export async function updateAskEntry(ctx: AppContext, user: UserRow, bot: BotRow, entryId: string, rule: AskEntryRule): Promise<void> {
  await loadEntry(ctx.db, bot, entryId);
  await ctx.db.update(botAskEntries).set({ rule, updatedAt: new Date() }).where(eq(botAskEntries.id, entryId));
  await logChange(ctx, user, bot, { change: "entry_updated", entryId, rule });
}

export async function deleteAskEntry(ctx: AppContext, user: UserRow, bot: BotRow, entryId: string): Promise<void> {
  await loadEntry(ctx.db, bot, entryId);
  await ctx.db.delete(botAskEntries).where(eq(botAskEntries.id, entryId));
  await logChange(ctx, user, bot, { change: "entry_deleted", entryId });
}
