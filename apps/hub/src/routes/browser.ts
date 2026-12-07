import {
  type BlockedDomainResponse,
  type BlockedDomainsResponse,
  BrowserLiveClientMessageSchema,
  type BrowserLoginResponse,
  BrowserLoginsQuerySchema,
  type BrowserLoginsResponse,
  BrowserProfileLogoutRequestSchema,
  type BrowserProfileResponse,
  type BrowserSiteRulesResponse,
  type BrowserStatusResponse,
  CreateBlockedDomainRequestSchema,
  CreateVaultLoginRequestSchema,
  SetVaultAccessRequestSchema,
  UpdateVaultLoginRequestSchema,
  type VaultLoginResponse,
  type VaultResponse,
  VaultUsageQuerySchema,
  type VaultUsageResponse,
} from "@redaktionen/shared";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAdmin, requireUser, sessionToken, userFromToken } from "../auth/sessions.js";
import { toBrowserLogin, toSiteRule } from "../browser/logins.js";
import { siteKeyOf } from "../browser/page.js";
import type { AppContext } from "../context.js";
import { browserBlockedDomains, browserScreenshots, browserSiteRules } from "../db/schema.js";
import { conflict, notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { logActivity } from "../services/activity.js";
import { loadOwnedBot } from "../services/bots.js";
import type { UserRow } from "../services/serialize.js";

/**
 * Milestone 5 step A: the browser (status, screenshots, "Logga in åt mig", site rules, blocked
 * domains, the live view) and the vault. Everything is the owner's own; admins only manage the
 * blocked domains.
 */
export function registerBrowserRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get("/browser", async (req): Promise<BrowserStatusResponse> => {
    const user = requireUser(req);
    const browser = ctx.browser.status(user.id);
    // G-08: the mark for the open page's site (null when it has none, or nothing is open).
    const strongLogin = browser.url ? await ctx.browserProfile.markFor(user.id, browser.url) : null;
    return { browser: { ...browser, strongLogin: browser.url && siteKeyOf(browser.url) ? strongLogin : null } };
  });

  // ------------------------------------------------------------------ M8 step C (G-08): logged-in sites, logout, reset

  app.get("/browser/profile", async (req): Promise<BrowserProfileResponse> => {
    const user = requireUser(req);
    return { profile: await ctx.browserProfile.view(user.id) };
  });

  /** "Logga ut från <sajt>": clears the site's cookies and storage in your profile, and its mark. */
  app.post("/browser/profile/logout", async (req): Promise<BrowserProfileResponse> => {
    const user = requireUser(req);
    const { domain } = parse(BrowserProfileLogoutRequestSchema, req.body);
    return { profile: await ctx.browserProfile.logout(user, domain) };
  });

  /** "Återställ webbläsaren": deletes your whole browser profile (every login and cookie) and every mark. */
  app.post("/browser/profile/reset", async (req): Promise<BrowserProfileResponse> => {
    const user = requireUser(req);
    return { profile: await ctx.browserProfile.reset(user) };
  });

  /** A card's or the model's screenshot: only its owner. */
  app.get("/browser/screenshots/:id", async (req, reply) => {
    const user = requireUser(req);
    const id = paramId(req.params, "Skärmbilden");
    const [row] = await db.select().from(browserScreenshots).where(eq(browserScreenshots.id, id));
    if (!row || row.ownerId !== user.id) throw notFound("Skärmbilden");
    return reply.header("content-type", row.mime).header("cache-control", "private, max-age=3600").send(row.data);
  });

  // ------------------------------------------------------------------ "Logga in åt mig"

  app.get("/browser/logins", async (req): Promise<BrowserLoginsResponse> => {
    const user = requireUser(req);
    const q = parse(BrowserLoginsQuerySchema, req.query);
    return { logins: (await ctx.browserLogins.list(user, q)).map(toBrowserLogin) };
  });

  app.get("/browser/logins/:id", async (req): Promise<BrowserLoginResponse> => {
    const user = requireUser(req);
    return { login: toBrowserLogin(await ctx.browserLogins.loadOwn(user, paramId(req.params, "Inloggningen"))) };
  });

  app.post("/browser/logins/:id/done", async (req): Promise<BrowserLoginResponse> => {
    const user = requireUser(req);
    return { login: toBrowserLogin(await ctx.browserLogins.decide(user, paramId(req.params, "Inloggningen"), "done")) };
  });

  app.post("/browser/logins/:id/cancel", async (req): Promise<BrowserLoginResponse> => {
    const user = requireUser(req);
    return { login: toBrowserLogin(await ctx.browserLogins.decide(user, paramId(req.params, "Inloggningen"), "cancelled")) };
  });

  // ------------------------------------------------------------------ site rules (W-07)

  app.get("/bots/:id/browser/site-rules", async (req): Promise<BrowserSiteRulesResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const rows = await db.select().from(browserSiteRules).where(eq(browserSiteRules.botId, bot.id)).orderBy(asc(browserSiteRules.domain));
    return { rules: rows.map(toSiteRule) };
  });

  app.delete("/bots/:id/browser/site-rules/:ruleId", async (req, reply) => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const ruleId = paramId(req.params, "Regeln", "ruleId");
    const [row] = await db
      .delete(browserSiteRules)
      .where(and(eq(browserSiteRules.id, ruleId), eq(browserSiteRules.botId, bot.id)))
      .returning();
    if (!row) throw notFound("Regeln");
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type: "browser.site_rule_deleted",
      objectType: "browser_site_rule",
      objectId: row.id,
      botId: bot.id,
      ownerId: user.id,
      payload: { domain: row.domain },
    });
    ctx.realtime.toUser(user.id, { type: "browser_site_rule.updated", botId: bot.id, rule: toSiteRule(row), deleted: true });
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ admin: blocked domains

  const toBlocked = (r: typeof browserBlockedDomains.$inferSelect) => ({
    id: r.id,
    domain: r.domain,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
  });

  app.get("/admin/browser/blocked-domains", async (req): Promise<BlockedDomainsResponse> => {
    requireAdmin(req);
    const rows = await db.select().from(browserBlockedDomains).orderBy(asc(browserBlockedDomains.domain));
    return { domains: rows.map(toBlocked) };
  });

  app.post("/admin/browser/blocked-domains", async (req, reply): Promise<BlockedDomainResponse> => {
    const user = requireAdmin(req);
    const { domain } = parse(CreateBlockedDomainRequestSchema, req.body);
    const clean = domain.replace(/\.$/, "");
    const [row] = await db.insert(browserBlockedDomains).values({ domain: clean, createdBy: user.id }).onConflictDoNothing().returning();
    if (!row) throw conflict(`${clean} är redan spärrad.`);
    await ctx.browser.refreshBlockedDomains();
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type: "browser.domain_blocked",
      objectType: "browser_blocked_domain",
      objectId: row.id,
      payload: { domain: clean },
    });
    reply.code(201);
    return { domain: toBlocked(row) };
  });

  app.delete("/admin/browser/blocked-domains/:id", async (req, reply) => {
    const user = requireAdmin(req);
    const id = paramId(req.params, "Domänen");
    const [row] = await db.delete(browserBlockedDomains).where(eq(browserBlockedDomains.id, id)).returning();
    if (!row) throw notFound("Domänen");
    await ctx.browser.refreshBlockedDomains();
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type: "browser.domain_unblocked",
      objectType: "browser_blocked_domain",
      objectId: row.id,
      payload: { domain: row.domain },
    });
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ the vault (A-01–A-05)

  app.get("/vault", async (req): Promise<VaultResponse> => {
    const user = requireUser(req);
    return { provider: ctx.vault.provider.info, logins: await ctx.vault.list(user) };
  });

  app.post("/vault/logins", async (req, reply): Promise<VaultLoginResponse> => {
    const user = requireUser(req);
    const body = parse(CreateVaultLoginRequestSchema, req.body);
    reply.code(201);
    return { login: await ctx.vault.create(user, body) };
  });

  app.get("/vault/logins/:id", async (req): Promise<VaultLoginResponse> => {
    const user = requireUser(req);
    return { login: await ctx.vault.getView(user, paramId(req.params, "Inloggningen")) };
  });

  app.patch("/vault/logins/:id", async (req): Promise<VaultLoginResponse> => {
    const user = requireUser(req);
    const body = parse(UpdateVaultLoginRequestSchema, req.body);
    return { login: await ctx.vault.update(user, paramId(req.params, "Inloggningen"), body) };
  });

  app.delete("/vault/logins/:id", async (req, reply) => {
    const user = requireUser(req);
    await ctx.vault.remove(user, paramId(req.params, "Inloggningen"));
    return reply.code(204).send();
  });

  app.put("/vault/logins/:id/access", async (req): Promise<VaultLoginResponse> => {
    const user = requireUser(req);
    const body = parse(SetVaultAccessRequestSchema, req.body);
    return { login: await ctx.vault.setAccess(user, paramId(req.params, "Inloggningen"), body.access) };
  });

  app.get("/vault/usage", async (req): Promise<VaultUsageResponse> => {
    const user = requireUser(req);
    const q = parse(VaultUsageQuerySchema, req.query);
    return { usage: await ctx.vault.usage(user, q.loginId) };
  });

  // ------------------------------------------------------------------ live view (W-03, W-05)

  /**
   * GET /browser/live — WebSocket, the logged-in person's own profile only. The same checks as
   * /ws: an Origin other than WEB_ORIGIN is refused (403) before the upgrade, and the session
   * cookie decides who you are. Frames go only to the profile's owner. Input is never logged.
   */
  const users = new WeakMap<FastifyRequest, UserRow | null>();
  const preValidation = async (req: FastifyRequest, reply: FastifyReply) => {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== ctx.config.webOrigin) {
      return reply.code(403).send({ error: { code: "forbidden", message: "Anslutningen kommer från en otillåten webbplats." } });
    }
    users.set(req, await userFromToken(ctx, sessionToken(ctx, req)));
  };
  app.get("/browser/live", { websocket: true, preValidation }, (socket, req) => {
    const user = users.get(req) ?? null;
    if (!user) {
      socket.close(4401, "Inte inloggad");
      return;
    }
    let handle: Awaited<ReturnType<typeof ctx.browser.openLive>> | null = null;
    let closed = false;
    const queued: unknown[] = [];
    let chain: Promise<void> = Promise.resolve();
    const onMessage = (raw: unknown) => {
      let data: unknown;
      try {
        data = JSON.parse(String(raw));
      } catch {
        return;
      }
      const parsed = BrowserLiveClientMessageSchema.safeParse(data);
      if (!parsed.success) {
        socket.send(JSON.stringify({ type: "error", message: "Ogiltigt meddelande." }));
        return;
      }
      if (!handle) queued.push(parsed.data);
      // One at a time, in order: typed text, Tab and Enter must not interleave.
      else {
        const h = handle;
        chain = chain.then(() => h.input(parsed.data)).catch(() => undefined);
      }
    };
    socket.on("message", onMessage);
    socket.on("close", () => {
      closed = true;
      handle?.close();
    });
    void ctx.browser
      .openLive(user.id, user.id, {
        send: (msg) => {
          if (socket.readyState === 1) socket.send(JSON.stringify(msg));
        },
      })
      .then(async (h) => {
        handle = h;
        if (closed) {
          h.close();
          return;
        }
        chain = chain.then(async () => {
          for (const m of queued.splice(0)) await h.input(m as never);
        });
      });
  });
}
