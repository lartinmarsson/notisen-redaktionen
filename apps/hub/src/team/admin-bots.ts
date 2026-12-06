import type { AdminBot, AdminBotsQuery, BotBlockedReason } from "@redaktionen/shared";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { bots, models, users } from "../db/schema.js";
import { badRequest } from "../lib/errors.js";
import { iso, isoOrNull } from "../lib/time.js";
import { type BotRow, toBotPublic } from "../services/serialize.js";
import { getSettings } from "../services/settings.js";

/**
 * U-07 (milestone 8 step A): the admin's list of every bot. The public profile plus operational facts — owner,
 * status, model, last activity, cost over 30 days, paused/blocked, whether the owner is deactivated. Never the DM,
 * memory, instructions, tools or connections (U-04).
 */

const CURSOR_PREFIX = "ab1:";

function encodeCursor(name: string, id: string): string {
  return Buffer.from(CURSOR_PREFIX + JSON.stringify([name, id]), "utf8").toString("base64url");
}

function decodeCursor(cursor: string): [string, string] {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    if (!raw.startsWith(CURSOR_PREFIX)) throw new Error();
    const v = JSON.parse(raw.slice(CURSOR_PREFIX.length)) as unknown;
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== "string" || typeof v[1] !== "string" || !UUID.test(v[1])) throw new Error();
    return [v[0], v[1]];
  } catch {
    throw badRequest("Ogiltig sidmarkör.");
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The columns besides the bot itself: owner, model, last activity, cost (30 days) and cost today. */
const extra = {
  sortName: sql<string>`lower(${bots.name})`,
  ownerName: users.name,
  ownerDeactivatedAt: users.deactivatedAt,
  modelName: models.displayName,
  lastActivityAt: sql<Date | null>`(select max(e.created_at) from events e where e.bot_id = ${bots.id})`.mapWith((v) => (v ? new Date(v) : null)),
  cost30d: sql<string>`(select coalesce(sum(r.cost_usd), 0) from runs r where r.bot_id = ${bots.id} and r.created_at >= now() - interval '30 days')`,
  costToday: sql<string>`(select coalesce(sum(r.cost_usd), 0) from runs r where r.bot_id = ${bots.id}
    and r.created_at >= (date_trunc('day', now() at time zone 'Europe/Stockholm') at time zone 'Europe/Stockholm'))`,
};

type Joined = {
  bot: BotRow;
  sortName: string;
  ownerName: string;
  ownerDeactivatedAt: Date | null;
  modelName: string | null;
  lastActivityAt: Date | null;
  cost30d: string;
  costToday: string;
};

function blockedReason(r: Joined, emergency: boolean): BotBlockedReason | null {
  if (emergency) return "emergency";
  if (r.bot.archived) return "archived";
  if (r.ownerDeactivatedAt) return "owner_inactive";
  if (r.bot.paused) return "paused";
  if (!r.bot.modelId) return "no_model";
  if (r.bot.dailyBudgetUsd !== null && Number(r.costToday) >= r.bot.dailyBudgetUsd) return "budget";
  return null;
}

function toAdminBot(r: Joined, emergency: boolean): AdminBot {
  return {
    ...toBotPublic(r.bot, r.ownerName),
    ownerActive: r.ownerDeactivatedAt === null,
    paused: r.bot.paused,
    isPrimary: r.bot.isPrimary,
    blockedReason: blockedReason(r, emergency),
    modelId: r.bot.modelId,
    modelName: r.bot.modelId ? r.modelName : null,
    lastActivityAt: isoOrNull(r.lastActivityAt),
    costUsd30d: Number(Number(r.cost30d).toFixed(6)),
    createdAt: iso(r.bot.createdAt),
  };
}

async function select(db: DbOrTx, where: SQL | undefined, limit?: number): Promise<Joined[]> {
  const q = db
    .select({ bot: bots, ...extra })
    .from(bots)
    .innerJoin(users, eq(users.id, bots.ownerId))
    .leftJoin(models, eq(models.id, bots.modelId))
    .where(where)
    .orderBy(asc(sql`lower(${bots.name})`), asc(bots.id));
  return (limit ? q.limit(limit) : q) as Promise<Joined[]>;
}

/** GET /admin/bots. */
export async function listAdminBots(db: DbOrTx, q: AdminBotsQuery): Promise<{ bots: AdminBot[]; nextCursor: string | null }> {
  const conds: SQL[] = [];
  if (q.ownerId) conds.push(eq(bots.ownerId, q.ownerId));
  if (q.q) conds.push(sql`${bots.name} ilike ${`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`);
  if (q.status) conds.push(eq(bots.status, q.status));
  if (q.archived !== undefined) conds.push(eq(bots.archived, q.archived));
  if (q.paused !== undefined) conds.push(eq(bots.paused, q.paused));
  if (q.ownerActive !== undefined) conds.push(q.ownerActive ? sql`${users.deactivatedAt} is null` : sql`${users.deactivatedAt} is not null`);
  if (q.cursor) {
    const [name, id] = decodeCursor(q.cursor);
    conds.push(sql`(lower(${bots.name}), ${bots.id}) > (${name}, ${id}::uuid)`);
  }
  const rows = await select(db, conds.length ? and(...conds) : undefined, q.limit + 1);
  const { emergencyStop } = await getSettings(db);
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    bots: page.map((r) => toAdminBot(r, emergencyStop)),
    nextCursor: rows.length > q.limit && last ? encodeCursor(last.sortName, last.bot.id) : null,
  };
}

/** A person's bots (GET /admin/users/:id/bots), or chosen bots, as the admin sees them. */
export async function adminBotsWhere(db: DbOrTx, where: SQL): Promise<AdminBot[]> {
  const rows = await select(db, where);
  const { emergencyStop } = await getSettings(db);
  return rows.map((r) => toAdminBot(r, emergencyStop));
}

export async function adminBot(db: DbOrTx, botId: string): Promise<AdminBot | null> {
  const [row] = await adminBotsWhere(db, eq(bots.id, botId));
  return row ?? null;
}
