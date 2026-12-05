import { and, eq, gt } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "../context.js";
import { sessions, users } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { AppError, forbidden } from "../lib/errors.js";
import type { UserRow } from "../services/serialize.js";

/**
 * The session layer. Sign-in methods (dev picker today, Google later) only call
 * `startSession` once they know who the user is; everything else reads `req.user`.
 */
export const SESSION_COOKIE = "redaktionen_session";

declare module "fastify" {
  interface FastifyRequest {
    user: UserRow | null;
  }
}

export async function userFromToken(ctx: AppContext, token: string | undefined): Promise<UserRow | null> {
  if (!token) return null;
  const [row] = await ctx.db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())));
  return row?.user ?? null;
}

export async function startSession(ctx: AppContext, reply: FastifyReply, userId: string): Promise<void> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + ctx.config.sessionTtlMs);
  await ctx.db.insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt });
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: ctx.config.cookieSecure,
    expires: expiresAt,
  });
}

export async function endSession(ctx: AppContext, req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await ctx.db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}

export function requireUser(req: FastifyRequest): UserRow {
  if (!req.user) throw new AppError(401, "unauthorized", "Du är inte inloggad.");
  return req.user;
}

export function requireAdmin(req: FastifyRequest): UserRow {
  const user = requireUser(req);
  if (user.role !== "admin") throw forbidden("Det här kräver admin-behörighet.");
  return user;
}
