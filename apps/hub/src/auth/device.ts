import {
  type DeviceClient, DeviceClientSchema, DeviceDecisionSchema, DeviceInspectSchema, type DeviceRequest,
  DeviceSecretSchema, type DeviceStart, DeviceStartSchema, type LinkedDevice,
} from "@redaktionen/shared";
import { randomBytes, randomInt } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "../context.js";
import { sessions, users } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { AppError, badRequest, forbidden, notFound } from "../lib/errors.js";
import { RateLimiter } from "../lib/rate-limit.js";
import { paramId, parse } from "../lib/validate.js";
import { originAllowed } from "../security.js";
import { logActivity } from "../services/activity.js";
import { requireUser, sessionKey, sessionToken, setSessionCookie } from "./sessions.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LIFETIME = 300;
const INTERVAL = 3;
const LIMIT = 512;

interface Grant {
  client: DeviceClient;
  codeHash: string;
  secretHash: string;
  expires: number;
  lastPoll?: number;
  review?: { browser: string; confirmation: string };
  approved?: { userId: string; browser: string };
}

function expired() {
  return new AppError(410, "not_found", "Koden gäller inte längre. Hämta en ny kod i datorappen.");
}

/** Device authorization for a single hub. Requests disappear on restart, independently of signed-in apps.
 * The short code is always typed in the normal browser. No token, code or redirect is accepted in a URL.
 * Only the app holding the independent 256-bit secret can collect a fresh HttpOnly session cookie.
 */
export function registerDeviceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const byCode = new Map<string, Grant>();
  const bySecret = new Map<string, Grant>();
  const now = () => ctx.clock.now().getTime();
  const begin = new RateLimiter(ctx.config.loginRateLimitPerMin, 60_000, now);
  const review = new RateLimiter(Math.min(10, ctx.config.loginRateLimitPerMin), 60_000, now);
  const polling = new RateLimiter(600, 60_000, now);

  function drop(grant: Grant) {
    bySecret.delete(grant.secretHash);
    byCode.delete(grant.codeHash);
  }

  function sweep() {
    const time = now();
    for (const grant of bySecret.values()) if (grant.expires <= time) drop(grant);
  }
  const timer = setInterval(sweep, 30_000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    byCode.clear();
    bySecret.clear();
  });

  function guard(req: FastifyRequest, reply: FastifyReply) {
    reply.header("cache-control", "no-store");
    if (!originAllowed(ctx, req)) throw forbidden();
    if (req.method === "POST" && req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
      throw badRequest("Förväntade JSON.");
    }
  }

  // A linked desktop cannot authorize further devices. Require the browser that reviewed this code.
  async function browser(req: FastifyRequest) {
    const user = requireUser(req);
    const key = sessionKey(sessionToken(ctx, req)!);
    const [active] = await ctx.db.select({ id: sessions.id }).from(sessions)
      .where(and(eq(sessions.tokenHash, key), eq(sessions.userId, user.id), isNull(sessions.deviceClient),
        gt(sessions.expiresAt, new Date())));
    if (!active) throw forbidden("Öppna länken i din vanliga webbläsare för att koppla en dator.");
    return { user, key };
  }

  function findCode(code: string) {
    const grant = byCode.get(sha256(code));
    if (!grant || grant.approved || grant.expires <= now()) throw expired();
    return grant;
  }

  app.post("/auth/device/start", { bodyLimit: 512 }, async (req, reply): Promise<DeviceStart> => {
    guard(req, reply);
    begin.check(req.ip);
    const { client } = parse(DeviceStartSchema, req.body);
    sweep();
    if (bySecret.size >= LIMIT) throw new AppError(429, "rate_limited", "För många anslutningar. Försök igen senare.");
    let code: string;
    do {
      code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    } while (byCode.has(sha256(code)));
    const deviceSecret = randomBytes(32).toString("hex");
    const grant: Grant = { client, codeHash: sha256(code), secretHash: sha256(deviceSecret), expires: now() + LIFETIME * 1000 };
    byCode.set(grant.codeHash, grant);
    bySecret.set(grant.secretHash, grant);
    return { deviceSecret, code: code.slice(0, 4) + "-" + code.slice(4), expiresIn: LIFETIME, interval: INTERVAL };
  });

  app.post("/auth/device/inspect", { bodyLimit: 512 }, async (req, reply): Promise<DeviceRequest> => {
    guard(req, reply);
    review.check(requireUser(req).id);
    const { code } = parse(DeviceInspectSchema, req.body);
    const { key } = await browser(req);
    const grant = findCode(code);
    const confirmation = randomBytes(32).toString("hex");
    grant.review = { browser: key, confirmation: sha256(confirmation) };
    return { client: grant.client, confirmation, expiresIn: Math.ceil((grant.expires - now()) / 1000) };
  });

  app.post("/auth/device/decide", { bodyLimit: 512 }, async (req, reply) => {
    guard(req, reply);
    const { user, key } = await browser(req);
    const { code, confirmation, approve } = parse(DeviceDecisionSchema, req.body);
    const grant = findCode(code);
    if (grant.review?.browser !== key || grant.review.confirmation !== sha256(confirmation)) throw expired();
    if (approve) {
      grant.approved = { userId: user.id, browser: key };
      grant.expires = Math.min(grant.expires, now() + 30_000);
      delete grant.review;
    } else {
      drop(grant);
    }
    return { ok: true };
  });

  app.post("/auth/device/cancel", { bodyLimit: 512 }, async (req, reply) => {
    guard(req, reply);
    polling.check(req.ip);
    const { deviceSecret } = parse(DeviceSecretSchema, req.body);
    const grant = bySecret.get(sha256(deviceSecret));
    if (grant) drop(grant);
    return { ok: true };
  });

  app.post("/auth/device/poll", { bodyLimit: 512 }, async (req, reply) => {
    guard(req, reply);
    polling.check(req.ip);
    const { deviceSecret } = parse(DeviceSecretSchema, req.body);
    const grant = bySecret.get(sha256(deviceSecret));
    if (!grant || grant.expires <= now()) throw expired();
    if (!grant.approved) {
      const time = now();
      if (grant.lastPoll !== undefined && time - grant.lastPoll < (INTERVAL - 0.5) * 1000) {
        reply.header("retry-after", INTERVAL);
        throw new AppError(429, "rate_limited", "Vänta några sekunder.");
      }
      grant.lastPoll = time;
      return { status: "pending" };
    }
    // Consume synchronously before the first await so two requests can never mint two sessions.
    drop(grant);
    const { userId, browser: browserKey } = grant.approved;
    if (req.user) throw badRequest("Logga ut ur datorappen innan du kopplar ett nytt konto.");
    const token = randomToken();
    const expiresAt = await ctx.db.transaction(async (tx) => {
      const [source] = await tx.select({ expiresAt: sessions.expiresAt }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, browserKey), eq(users.id, userId), isNull(users.deactivatedAt),
          isNull(sessions.deviceClient), gt(sessions.expiresAt, new Date()))).for("share");
      if (!source || grant.expires <= now()) throw expired();
      const until = new Date(Math.min(source.expiresAt.getTime(), Date.now() + ctx.config.sessionTtlMs));
      await tx.insert(sessions).values({ userId, tokenHash: sessionKey(token), expiresAt: until, deviceClient: grant.client });
      await logActivity(tx, {
        actorType: "user", actorId: userId, type: "auth.login", objectType: "user",
        objectId: userId, ownerId: userId, payload: { method: "device", client: grant.client },
      });
      return until;
    });
    setSessionCookie(ctx, reply, token, expiresAt);
    return { status: "approved" };
  });

  app.get("/auth/devices", async (req, reply): Promise<{ devices: LinkedDevice[] }> => {
    guard(req, reply);
    const user = requireUser(req);
    const current = sessionKey(sessionToken(ctx, req)!);
    const rows = await ctx.db.select().from(sessions).where(and(eq(sessions.userId, user.id),
      isNotNull(sessions.deviceClient), gt(sessions.expiresAt, new Date()))).orderBy(desc(sessions.createdAt));
    return { devices: rows.map((row) => ({
      id: row.id, client: DeviceClientSchema.parse(row.deviceClient), current: row.tokenHash === current,
      createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(),
    })) };
  });

  app.delete("/auth/devices/:id", async (req, reply) => {
    guard(req, reply);
    const user = requireUser(req);
    const id = paramId(req.params, "Datorn");
    const [revoked] = await ctx.db.delete(sessions).where(and(eq(sessions.userId, user.id),
      eq(sessions.id, id), isNotNull(sessions.deviceClient))).returning({ key: sessions.tokenHash });
    if (!revoked) throw notFound("Datorn");
    ctx.realtime.closeSession(user.id, revoked.key);
    await logActivity(ctx.db, {
      actorType: "user", actorId: user.id, type: "auth.logout", objectType: "user",
      objectId: user.id, ownerId: user.id, payload: { method: "device" },
    });
    return { ok: true };
  });
}
