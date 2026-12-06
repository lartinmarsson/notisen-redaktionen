import type { FastifyInstance, FastifyRequest } from "fastify";
import { sessionToken } from "./auth/sessions.js";
import type { AppContext } from "./context.js";
import { AppError } from "./lib/errors.js";

/**
 * M7: production hardening that applies to every hub response.
 *
 * - Security headers on everything the hub sends (JSON, the sign-in refusal page, files): no MIME sniffing,
 *   no framing, no referrer to other sites, and a CSP that lets nothing run or load (the hub serves no
 *   scripts; the app sets its own headers, see docker/Caddyfile).
 * - Origin check (CSRF): a state-changing request (POST/PUT/PATCH/DELETE) that carries the session cookie
 *   must come from WEB_ORIGIN. Browsers send Origin on such requests; one from another origin, or marked
 *   cross-site/same-site by Sec-Fetch-Site, is refused with 403. A request without a session cookie is not
 *   affected (public webhooks, sign-in). SameSite=Lax on the cookie is the second layer.
 */
const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function originAllowed(ctx: Pick<AppContext, "config">, req: Pick<FastifyRequest, "headers">): boolean {
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== ctx.config.webOrigin) return false;
  const site = req.headers["sec-fetch-site"];
  if (typeof site === "string" && site !== "same-origin" && site !== "none") {
    // A browser says the request comes from another site. Allowed only if it also names our origin.
    return origin === ctx.config.webOrigin;
  }
  return true;
}

export function registerSecurityHooks(app: FastifyInstance, ctx: AppContext): void {
  app.addHook("onRequest", async (req) => {
    if (!UNSAFE_METHODS.has(req.method)) return;
    if (!sessionToken(ctx, req)) return;
    if (!originAllowed(ctx, req)) {
      req.log.warn({ origin: req.headers.origin ?? null, site: req.headers["sec-fetch-site"] ?? null }, "Förfrågan från annat ursprung nekad");
      throw new AppError(403, "forbidden", "Förfrågan kom från en annan webbplats och nekades.");
    }
  });
  app.addHook("onSend", async (_req, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!reply.hasHeader(name)) reply.header(name, value);
    }
    return payload;
  });
}

/** Request logs: method, path without the query string (codes, states, tokens never reach a log), client address. */
export const requestLogSerializers = {
  req(req: { method?: string; url?: string; ip?: string; socket?: { remoteAddress?: string } }) {
    return { method: req.method, url: (req.url ?? "").split("?")[0], remoteAddress: req.ip ?? req.socket?.remoteAddress };
  },
};
