import { DevLoginRequestSchema, type DevUsersResponse, type MeResponse, type OkResponse } from "@redaktionen/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.js";
import { users } from "../db/schema.js";
import { notFound } from "../lib/errors.js";
import { RateLimiter } from "../lib/rate-limit.js";
import { parse } from "../lib/validate.js";
import { logActivity } from "../services/activity.js";
import { ensureDefaultBot } from "../services/bots.js";
import { toUser } from "../services/serialize.js";
import { endSession, requireUser, sessionKey, sessionToken, startSession } from "./sessions.js";

/** AUTH_MODE=dev: pick any user in the database, no passwords. */
export function registerDevAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  // M7: rate-limited only when exposed beyond this machine (DEV_AUTH_ALLOW_REMOTE); locally and in the
  // tests and e2e suites people sign in far more often than a limit for strangers would allow.
  const limiter = ctx.config.devAuthAllowRemote ? new RateLimiter(ctx.config.loginRateLimitPerMin) : null;
  // M7: deactivated people are not offered and cannot sign in.
  app.get("/auth/dev-users", async (): Promise<DevUsersResponse> => {
    const rows = await ctx.db.select().from(users).where(isNull(users.deactivatedAt)).orderBy(asc(users.name));
    return { users: rows.map(toUser) };
  });

  app.post("/auth/dev-login", async (req, reply): Promise<MeResponse> => {
    limiter?.check(req.ip);
    const { userId } = parse(DevLoginRequestSchema, req.body);
    const [user] = await ctx.db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deactivatedAt)));
    if (!user) throw notFound("Användaren");
    await ensureDefaultBot(ctx, user);
    await ctx.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    await startSession(ctx, reply, user.id);
    await logActivity(ctx.db, {
      actorType: "user",
      actorId: user.id,
      type: "auth.login",
      objectType: "user",
      objectId: user.id,
      ownerId: user.id,
      payload: { method: "dev" },
    });
    return { user: toUser(user) };
  });
}

export function registerSessionRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get("/auth/me", async (req): Promise<MeResponse> => ({ user: toUser(requireUser(req)) }));

  app.post("/auth/logout", async (req, reply): Promise<OkResponse> => {
    const user = req.user;
    const token = sessionToken(ctx, req);
    await endSession(ctx, req, reply);
    // M7 step B: this browser's sockets close at once (4401); the person's other sessions stay signed in.
    if (user && token) ctx.realtime.closeSession(user.id, sessionKey(token));
    if (user) {
      await logActivity(ctx.db, {
        actorType: "user",
        actorId: user.id,
        type: "auth.logout",
        objectType: "user",
        objectId: user.id,
        ownerId: user.id,
      });
    }
    return { ok: true };
  });
}
