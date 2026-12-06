import type { AuthConfigResponse } from "@redaktionen/shared";
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { GoogleAuthConfig } from "../config.js";
import type { AppContext } from "../context.js";
import { authLoginStates, users } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import { RateLimiter } from "../lib/rate-limit.js";
import { logActivity } from "../services/activity.js";
import { publishUserChange } from "../services/users.js";
import { ensureDefaultBot, isUniqueViolation } from "../services/bots.js";
import type { UserRow } from "../services/serialize.js";
import { type IdTokenClaims, OidcClient, OidcError, randomUrlToken } from "./oidc.js";
import { startSession } from "./sessions.js";

/**
 * M7 (U-01): sign-in with Google (OpenID Connect, authorization code flow with PKCE, state and nonce).
 *
 *   GET /auth/config                 public: which sign-in the login page should show
 *   GET /auth/google/start?returnTo= sends the browser to Google
 *   GET /auth/google/callback        Google sends the browser back here (through the app: /api/auth/google/callback)
 *
 * Who gets in: a person who already exists in `users` (matched on Google's id once linked, otherwise on
 * the verified e-mail, case-insensitive) and is not deactivated. With AUTH_ALLOWED_DOMAINS, a person whose
 * verified e-mail is in one of the domains AND whose Google Workspace domain (the `hd` claim) is the same
 * joins as a member on the first sign-in. Everyone else gets a Swedish refusal page (403) and an
 * `auth.login_refused` event. No token, code or claim other than the verified e-mail is ever stored or logged.
 */

const STATE_TTL_MS = 10 * 60_000;

export type RefusalReason =
  | "state"
  | "provider_error"
  | "token"
  | "email_unverified"
  | "unknown_person"
  | "deactivated"
  | "account_mismatch"
  | "rate_limited";

const REFUSAL_TEXT: Record<RefusalReason, { title: string; body: string }> = {
  state: {
    title: "Inloggningen gick inte att slutföra",
    body: "Länken har redan använts eller gått ut, eller så startades inloggningen i en annan webbläsare. Börja om från inloggningssidan.",
  },
  provider_error: {
    title: "Inloggningen avbröts",
    body: "Google slutförde inte inloggningen. Börja om från inloggningssidan.",
  },
  token: {
    title: "Inloggningen gick inte att verifiera",
    body: "Svaret från Google gick inte att kontrollera, så du loggades inte in. Försök igen om en stund. Händer det igen, kontakta en administratör.",
  },
  email_unverified: {
    title: "E-postadressen är inte bekräftad",
    body: "Google har inte bekräftat e-postadressen på kontot du valde. Logga in med ditt jobbkonto, eller bekräfta adressen hos Google först.",
  },
  unknown_person: {
    title: "Du har inte tillgång till Redaktionen",
    body: "Kontot du loggade in med finns inte bland personerna i Redaktionen. Be en administratör att lägga till din e-postadress, och logga sedan in igen med samma konto.",
  },
  deactivated: {
    title: "Ditt konto är avstängt",
    body: "En administratör har stängt av ditt konto i Redaktionen. Kontakta en administratör om du behöver tillgång igen.",
  },
  account_mismatch: {
    title: "Kontot hör till någon annan",
    body: "E-postadressen är redan kopplad till ett annat Google-konto i Redaktionen. Kontakta en administratör.",
  },
  rate_limited: {
    title: "För många inloggningsförsök",
    body: "Det har gjorts för många inloggningsförsök från din adress. Vänta en minut och försök igen.",
  },
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** The refusal page: plain HTML, no script, a link back to the app's login page. */
export function refusalPage(reason: RefusalReason): string {
  const t = REFUSAL_TEXT[reason];
  return `<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(t.title)} – Redaktionen</title>
<meta name="color-scheme" content="light dark">
<style>
:root{color-scheme:light dark;--bg:#f6f6f4;--fg:#1c1c1a;--card:#fff;--line:#e4e4e0;--btn:#1c1c1a;--btn-fg:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ececea;--card:#1f1f1d;--line:#33332f;--btn:#ececea;--btn-fg:#141413}}
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg);margin:0;display:flex;flex-direction:column;min-height:100vh;align-items:center;justify-content:center;padding:24px;gap:20px}
.wordmark{font-weight:700;font-size:1.1rem;letter-spacing:-0.01em;color:var(--fg)}
main{background:var(--card);border:1px solid var(--line);border-radius:12px;max-width:440px;padding:32px}
h1{font-size:1.25rem;margin:0 0 12px}
p{line-height:1.5;margin:0 0 20px}
a{display:inline-block;background:var(--btn);color:var(--btn-fg);text-decoration:none;padding:10px 16px;border-radius:8px}
</style>
</head>
<body>
<div class="wordmark" aria-label="Redaktionen">Redaktionen</div>
<main>
<h1>${escapeHtml(t.title)}</h1>
<p>${escapeHtml(t.body)}</p>
<a href="/logga-in">Till inloggningen</a>
</main>
</body>
</html>
`;
}

/** A path inside the app ("/x", not "//host" or "/\host"); anything else becomes "/". */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value.length > 500) return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (/[\u0000-\u001f\u007f]/.test(value)) return "/";
  return value;
}

export function loginStateCookieName(ctx: Pick<AppContext, "config">): string {
  return ctx.config.cookieSecure ? "__Host-redaktionen_login" : "redaktionen_login";
}

/** GET /auth/config — registered in every mode. */
export function registerAuthConfigRoute(app: FastifyInstance, ctx: AppContext): void {
  app.get(
    "/auth/config",
    async (): Promise<AuthConfigResponse> => ({
      authMode: ctx.config.authMode,
      // The browser reaches the hub through the app's /api proxy.
      loginUrl: ctx.config.authMode === "google" ? "/api/auth/google/start" : null,
    }),
  );
}

export function registerGoogleAuthRoutes(app: FastifyInstance, ctx: AppContext, google: GoogleAuthConfig, client?: OidcClient): void {
  const oidc =
    client ??
    new OidcClient({ issuer: google.issuer, clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: google.redirectUri });
  const limiter = new RateLimiter(ctx.config.loginRateLimitPerMin);
  const cookieName = loginStateCookieName(ctx);
  const cookieOpts = { path: "/", httpOnly: true, sameSite: "lax" as const, secure: ctx.config.cookieSecure };

  async function refuse(req: FastifyRequest, reply: FastifyReply, reason: RefusalReason, extra: { email?: string; detail?: string } = {}) {
    // Logged: the reason, Google's verified e-mail when there is one (so an admin can see who tried), and
    // the failing check's name. Never a token, a code or other claims.
    req.log.warn({ reason, detail: extra.detail }, "Google-inloggning nekad");
    await logActivity(ctx.db, {
      actorType: "system",
      type: "auth.login_refused",
      payload: { method: "google", reason, ...(extra.detail ? { detail: extra.detail } : {}), ...(extra.email ? { email: extra.email } : {}) },
    });
    reply.clearCookie(cookieName, cookieOpts);
    return reply
      .code(reason === "rate_limited" ? 429 : 403)
      .type("text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .send(refusalPage(reason));
  }

  app.get("/auth/google/start", async (req, reply) => {
    if (!limiter.hit(req.ip)) return refuse(req, reply, "rate_limited");
    const q = req.query as { returnTo?: unknown };
    const state = randomUrlToken();
    const nonce = randomUrlToken();
    const codeVerifier = randomUrlToken(48);
    let url: string;
    try {
      url = await oidc.authorizationUrl({ state, nonce, codeVerifier });
    } catch (err) {
      return refuse(req, reply, "token", { detail: err instanceof OidcError ? err.reason : "start" });
    }
    await ctx.db.delete(authLoginStates).where(lt(authLoginStates.expiresAt, new Date(Date.now() - 3600_000)));
    await ctx.db.insert(authLoginStates).values({
      stateHash: sha256(state),
      nonce,
      codeVerifier,
      returnTo: safeReturnTo(q.returnTo),
      expiresAt: new Date(Date.now() + STATE_TTL_MS),
    });
    reply.setCookie(cookieName, state, { ...cookieOpts, maxAge: STATE_TTL_MS / 1000 });
    return reply.header("cache-control", "no-store").redirect(url, 302);
  });

  app.get("/auth/google/callback", async (req, reply) => {
    if (!limiter.hit(req.ip)) return refuse(req, reply, "rate_limited");
    const q = req.query as { state?: unknown; code?: unknown; error?: unknown };
    const state = typeof q.state === "string" ? q.state : "";
    const cookieState = req.cookies[cookieName] ?? "";
    // The state must be the one this browser started with, and unused (single use, atomically).
    if (!state || state !== cookieState) return refuse(req, reply, "state", { detail: state ? "cookie_mismatch" : "missing" });
    const [login] = await ctx.db
      .update(authLoginStates)
      .set({ usedAt: new Date() })
      .where(and(eq(authLoginStates.stateHash, sha256(state)), isNull(authLoginStates.usedAt), gt(authLoginStates.expiresAt, new Date())))
      .returning();
    if (!login) return refuse(req, reply, "state", { detail: "used_or_expired" });
    if (typeof q.error === "string" || typeof q.code !== "string" || !q.code) {
      return refuse(req, reply, "provider_error", { detail: typeof q.error === "string" ? q.error.slice(0, 40) : "no_code" });
    }

    let claims: IdTokenClaims;
    try {
      claims = await oidc.finish({ code: q.code, codeVerifier: login.codeVerifier, nonce: login.nonce });
    } catch (err) {
      return refuse(req, reply, "token", { detail: err instanceof OidcError ? err.reason : "unknown" });
    }
    const verified = claims.email_verified === true || claims.email_verified === "true";
    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    if (!email || !verified) return refuse(req, reply, "email_unverified");

    const outcome = await findOrAdmit(ctx, google, claims, email);
    if ("refused" in outcome) return refuse(req, reply, outcome.refused, { email });
    const user = outcome.user;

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
      payload: { method: "google", ...(outcome.created ? { created: true } : {}), ...(outcome.linked ? { linked: true } : {}) },
    });
    reply.clearCookie(cookieName, cookieOpts);
    return reply.header("cache-control", "no-store").redirect(login.returnTo, 302);
  });
}

type Outcome = { user: UserRow; created?: boolean; linked?: boolean } | { refused: RefusalReason };

async function findOrAdmit(ctx: AppContext, google: GoogleAuthConfig, claims: IdTokenClaims, email: string): Promise<Outcome> {
  const rows = await ctx.db
    .select()
    .from(users)
    .where(or(eq(users.googleSub, claims.sub), sql`lower(${users.email}) = ${email}`));
  const bySub = rows.find((u) => u.googleSub === claims.sub);
  const byEmail = rows.find((u) => u.email.toLowerCase() === email);
  const existing = bySub ?? byEmail;
  if (existing) {
    if (existing.deactivatedAt) return { refused: "deactivated" };
    if (bySub) return { user: bySub };
    // First Google sign-in for this person: link the Google id. A different Google account with the same
    // address (a recreated account) is not let in silently; an admin changing the e-mail unlinks.
    if (existing.googleSub && existing.googleSub !== claims.sub) return { refused: "account_mismatch" };
    try {
      const [linked] = await ctx.db
        .update(users)
        .set({ googleSub: claims.sub })
        .where(and(eq(users.id, existing.id), isNull(users.googleSub)))
        .returning();
      if (!linked) return { refused: "account_mismatch" };
      return { user: linked, linked: true };
    } catch (err) {
      if (isUniqueViolation(err)) return { refused: "account_mismatch" };
      throw err;
    }
  }
  // Allowed domains: the address's domain must be listed AND Google must vouch for it as the Workspace
  // domain (`hd`); a consumer account with a matching address (no hd) is not enough.
  const domain = email.split("@")[1] ?? "";
  const hd = typeof claims.hd === "string" ? claims.hd.toLowerCase() : "";
  if (!domain || !google.allowedDomains.includes(domain) || hd !== domain) return { refused: "unknown_person" };
  const name = (typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : email.split("@")[0]!).slice(0, 100);
  try {
    const [created] = await ctx.db.insert(users).values({ email, name, role: "member", googleSub: claims.sub }).returning();
    await logActivity(ctx.db, {
      actorType: "system",
      type: "user.created",
      objectType: "user",
      objectId: created!.id,
      ownerId: created!.id,
      payload: { via: "allowed_domain", domain, role: "member" },
    });
    await publishUserChange(ctx, created!);
    return { user: created!, created: true };
  } catch (err) {
    if (isUniqueViolation(err)) return { refused: "account_mismatch" };
    throw err;
  }
}
