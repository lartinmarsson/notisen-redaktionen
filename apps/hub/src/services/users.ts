import type { AdminUser, CreateUserRequest, Role, UpdateUserRequest } from "@redaktionen/shared";
import { and, asc, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { endAllSessions } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { approvals, bots, routineRuns, runQueue, users } from "../db/schema.js";
import { AppError, notFound } from "../lib/errors.js";
import { iso, isoOrNull } from "../lib/time.js";
import { logActivity } from "./activity.js";
import { isUniqueViolation } from "./bots.js";
import { toApproval, type UserRow } from "./serialize.js";

/**
 * M7: the people who may sign in, managed by admins (GET/POST/PATCH /admin/users).
 *
 * Deactivating a person (PATCH active:false) takes effect at once:
 * - every session is deleted and their open realtime sockets are closed, so the app signs them out;
 * - Google and the dev login refuse them;
 * - their bots' running and parked tasks are stopped (stop kind "owner_deactivated"; what was already done
 *   stays done), queued work for the bots is cancelled, and the bots take no new work: messages, routines,
 *   webhooks, scans, suggestions, the reflection and questions from other bots are skipped or refused
 *   with the reason owner_inactive;
 * - questions, hand-overs, approval cards and colleagues' Slack questions waiting for their decision close
 *   now as cancelled, with the reason (step A2), instead of waiting for their deadline;
 * - their Slack connections stop and show "off" (reason given); `enabled` is kept;
 * - nothing is deleted: bots, threads, memory, routines and connections stay as they are;
 * - M8 step A: they stop being anyone's substitute (G-04). Their bots can be moved to someone else or archived by an
 *   admin (POST /admin/users/:id/bots/transfer, …/archive; see team/transfer.ts).
 * Reactivating clears the flag and starts their enabled Slack connections again; routines continue at their
 * next due time (missed runs are not caught up, apart from the usual one-hour catch-up after a restart).
 */

export async function toAdminUser(db: DbOrTx, u: UserRow): Promise<AdminUser> {
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(bots).where(eq(bots.ownerId, u.id));
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: u.deactivatedAt === null,
    deactivatedAt: isoOrNull(u.deactivatedAt),
    lastLoginAt: isoOrNull(u.lastLoginAt),
    googleLinked: u.googleSub !== null,
    botCount: Number(n),
    slackMemberId: u.slackMemberId,
    createdAt: iso(u.createdAt),
  };
}

export async function listAdminUsers(db: DbOrTx): Promise<AdminUser[]> {
  const rows = await db.select().from(users).orderBy(asc(users.name));
  const counts = await db.select({ ownerId: bots.ownerId, n: count() }).from(bots).groupBy(bots.ownerId);
  const byOwner = new Map(counts.map((c) => [c.ownerId, Number(c.n)]));
  return rows.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: u.deactivatedAt === null,
    deactivatedAt: isoOrNull(u.deactivatedAt),
    lastLoginAt: isoOrNull(u.lastLoginAt),
    googleLinked: u.googleSub !== null,
    botCount: byOwner.get(u.id) ?? 0,
    slackMemberId: u.slackMemberId,
    createdAt: iso(u.createdAt),
  }));
}

async function emailTaken(db: DbOrTx, email: string, exceptId?: string): Promise<boolean> {
  const conds = [sql`lower(${users.email}) = ${email.toLowerCase()}`];
  if (exceptId) conds.push(ne(users.id, exceptId));
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(...conds));
  return Boolean(row);
}

const EMAIL_TAKEN = "Det finns redan en person med den e-postadressen.";

/** Adds a person (admin, or the user:add command for the first admin). E-mail is stored in lower case. */
export async function createUser(db: DbOrTx, input: CreateUserRequest, actor: { id: string } | null): Promise<UserRow> {
  const email = input.email.trim().toLowerCase();
  if (await emailTaken(db, email)) throw new AppError(409, "user_email_taken", EMAIL_TAKEN);
  let row: UserRow;
  try {
    [row] = (await db
      .insert(users)
      .values({ email, name: input.name.trim(), role: input.role ?? "member" })
      .returning()) as [UserRow];
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, "user_email_taken", EMAIL_TAKEN);
    throw err;
  }
  await logActivity(db, {
    actorType: actor ? "user" : "system",
    actorId: actor?.id ?? null,
    type: "user.created",
    objectType: "user",
    objectId: row.id,
    ownerId: row.id,
    payload: { role: row.role, via: actor ? "admin" : "cli" },
  });
  return row;
}

async function activeAdmins(db: DbOrTx, exceptId: string): Promise<number> {
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.deactivatedAt), ne(users.id, exceptId)));
  return Number(n);
}

/**
 * Approval cards owned by a deactivated person that are still open (stopping their bots' runs closes the cards
 * of those runs; this catches any other): closed as cancelled with the reason, and a run parked on one stops.
 */
async function closeApprovalsOf(ctx: AppContext, userId: string): Promise<number> {
  const closed = await ctx.db
    .update(approvals)
    .set({ status: "cancelled", resolutionNote: "Stängdes utan beslut eftersom ägaren är avstängd.", decidedAt: new Date() })
    .where(and(eq(approvals.ownerId, userId), eq(approvals.status, "pending")))
    .returning();
  for (const a of closed) {
    ctx.realtime.toUser(a.ownerId, { type: "approval.resolved", botId: a.botId, approval: toApproval(a) });
    await logActivity(ctx.db, {
      actorType: "system",
      type: "approval.closed",
      objectType: "approval",
      objectId: a.id,
      botId: a.botId,
      ownerId: a.ownerId,
      payload: { tool: a.tool, runId: a.runId, reason: "owner_deactivated" },
    });
    await ctx.engine.stop(a.runId, "owner_deactivated");
  }
  return closed.length;
}

/**
 * M7 step B: who needs to know that a person changed. Admins get the person as in GET /admin/users; everyone gets
 * a data-free `colleagues.changed` (pickers and colleague lists refetch).
 */
export async function publishUserChange(ctx: AppContext, row: UserRow): Promise<void> {
  const user = await toAdminUser(ctx.db, row);
  const admins = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.deactivatedAt)));
  for (const a of admins) ctx.realtime.toUser(a.id, { type: "user.changed", user });
  ctx.realtime.toAll({ type: "colleagues.changed" });
}

export async function updateUser(ctx: AppContext, actor: UserRow, userId: string, patch: UpdateUserRequest): Promise<UserRow> {
  const { db } = ctx;
  const [current] = await db.select().from(users).where(eq(users.id, userId));
  if (!current) throw notFound("Personen");
  const deactivate = patch.active === false && current.deactivatedAt === null;
  const reactivate = patch.active === true && current.deactivatedAt !== null;
  const demote = patch.role === "member" && current.role === "admin";
  if (userId === actor.id && (deactivate || demote)) {
    throw deactivate
      ? new AppError(409, "user_self_deactivate", "Du kan inte stänga av dig själv.")
      : new AppError(409, "user_self_demote", "Du kan inte ta bort din egen admin-behörighet.");
  }
  if ((deactivate || demote) && current.role === "admin" && (await activeAdmins(db, userId)) === 0) {
    throw new AppError(409, "user_last_admin", "Det måste finnas minst en aktiv admin.");
  }
  const set: Partial<typeof users.$inferInsert> = {};
  const fields: string[] = [];
  if (patch.name !== undefined && patch.name.trim() !== current.name) {
    set.name = patch.name.trim();
    fields.push("name");
  }
  if (patch.role !== undefined && patch.role !== current.role) {
    set.role = patch.role as Role;
    fields.push("role");
  }
  if (patch.email !== undefined) {
    const email = patch.email.trim().toLowerCase();
    if (email !== current.email.toLowerCase()) {
      if (await emailTaken(db, email, userId)) throw new AppError(409, "user_email_taken", EMAIL_TAKEN);
      set.email = email;
      // A new address is a new identity: the next Google sign-in links again by e-mail.
      set.googleSub = null;
      fields.push("email");
    }
  }
  if (deactivate) set.deactivatedAt = new Date();
  if (reactivate) set.deactivatedAt = null;
  if (Object.keys(set).length === 0) return current;

  let row: UserRow;
  try {
    [row] = (await db.update(users).set(set).where(eq(users.id, userId)).returning()) as [UserRow];
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, "user_email_taken", EMAIL_TAKEN);
    throw err;
  }
  const audit = (type: "user.updated" | "user.deactivated" | "user.reactivated", payload: Record<string, unknown> = {}) =>
    logActivity(db, { actorType: "user", actorId: actor.id, type, objectType: "user", objectId: userId, ownerId: userId, payload });
  if (fields.length) await audit("user.updated", { fields, ...(set.role ? { role: set.role } : {}) });

  if (deactivate) {
    const sessionsEnded = await endAllSessions(db, userId);
    const socketsClosed = ctx.realtime.closeUser(userId);
    const owned = await db.select({ id: bots.id }).from(bots).where(eq(bots.ownerId, userId));
    for (const b of owned) await ctx.engine.stopBotRuns(b.id, "owner_deactivated");
    // What waits for the person's decision closes now, truthfully, instead of waiting for its deadline.
    const permissionsClosed = await ctx.exchanges.closeForInactiveOwner(userId);
    const approvalsClosed = await closeApprovalsOf(ctx, userId);
    const slackRequestsClosed = await ctx.slack.closeRequestsForInactiveOwner(userId);
    await ctx.slack.suspendOwner(userId);
    // M8 step A (G-04): a deactivated person is no longer anyone's substitute.
    const substitutionsEnded = await ctx.substitutes.endForDeactivated(userId);
    // Work already queued for the bots is cancelled (owner_inactive) instead of waiting.
    if (owned.length) {
      const queued = await db
        .selectDistinct({ threadId: runQueue.threadId })
        .from(runQueue)
        .where(
          and(
            inArray(
              runQueue.botId,
              owned.map((b) => b.id),
            ),
            eq(runQueue.status, "waiting"),
          ),
        );
      const quiet = await db.selectDistinct({ threadId: routineRuns.backgroundThreadId }).from(routineRuns)
        .where(and(inArray(routineRuns.botId, owned.map(b => b.id)), eq(routineRuns.status, "queued")));
      for (const id of new Set([...queued, ...quiet].map(q => q.threadId))) if (id) await ctx.engine.drain(id);
    }
    await audit("user.deactivated", {
      sessionsEnded,
      socketsClosed,
      bots: owned.length,
      permissionsClosed,
      approvalsClosed,
      slackRequestsClosed,
      substitutionsEnded,
    });
  }
  if (reactivate) {
    await ctx.slack.resumeOwner(userId);
    // M7 step C: connector triggers start over from now ("Bevakar från …"): nothing from the inactive time fires.
    await ctx.connectorTriggers.rebaselineOwner(userId);
    await audit("user.reactivated");
  }
  await publishUserChange(ctx, row);
  // The person's own view of themselves (name, role) – and a signed-out person gets nothing.
  return row;
}
