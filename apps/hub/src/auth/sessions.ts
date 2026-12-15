import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { sessions, users } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { AppError, forbidden } from "../lib/errors.js";
import type { UserRow } from "../services/serialize.js";

/**
 * The session layer. Sign-in methods (the dev picker, Google) only call `startSession` once they
 * know who the user is; everything else reads `req.user`.
 *
 * The cookie is `__Host-redaktionen_session` behind HTTPS (Secure, Path=/, no Domain: the browser
 * then refuses it from anything but this exact origin over HTTPS) and `redaktionen_session` on
 * plain-http localhost. Use `sessionCookieName(ctx)`; SESSION_COOKIE is the http name.
 */
export const SESSION_COOKIE = "redaktionen_session";

export function sessionCookieName(ctx: Pick<AppContext, "config">): string {
  return ctx.config.sessionCookieName;
}

declare module "fastify" {
  interface FastifyRequest {
    user: UserRow | null;
  }
}

/** The signed-in person for a session token; null when unknown, expired or deactivated (M7). */
export async function userFromToken(ctx: AppContext, token: string | undefined): Promise<UserRow | null> {
  if (!token) return null;
  const [row] = await ctx.db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date()), isNull(users.deactivatedAt)));
  return row?.user ?? null;
}

/** M7 step B: identifies a session in memory (the token's hash, as stored), e.g. to close its sockets at logout. */
export function sessionKey(token: string): string {
  return sha256(token);
}

export function sessionToken(ctx: AppContext, req: FastifyRequest): string | undefined {
  return req.cookies[sessionCookieName(ctx)];
}

export async function startSession(ctx: AppContext, reply: FastifyReply, userId: string): Promise<void> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + ctx.config.sessionTtlMs);
  await ctx.db.insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt });
  setSessionCookie(ctx, reply, token, expiresAt);
}

export function setSessionCookie(ctx: AppContext, reply: FastifyReply, token: string, expiresAt: Date): void {
  reply.setCookie(sessionCookieName(ctx), token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: ctx.config.cookieSecure,
    expires: expiresAt,
  });
}

export async function endSession(ctx: AppContext, req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = sessionToken(ctx, req);
  if (token) await ctx.db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  reply.clearCookie(sessionCookieName(ctx), { path: "/", httpOnly: true, sameSite: "lax", secure: ctx.config.cookieSecure });
}

/** M7: every session of a person ends (deactivation). */
export async function endAllSessions(db: DbOrTx, userId: string): Promise<number> {
  const gone = await db.delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
  return gone.length;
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
