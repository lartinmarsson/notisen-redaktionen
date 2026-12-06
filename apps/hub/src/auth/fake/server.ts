import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * M7: a fake OpenID Connect provider shaped like Google's, for the hub's tests and for trying Google
 * sign-in without Google (docker test, docs/drift.md). Nothing in it talks to Google.
 *
 *   GET  /.well-known/openid-configuration   discovery
 *   GET  /jwks                                its public RSA key (kid "fake-1")
 *   GET  /authorize                           "signs in" the next identity at once and redirects back with code + state
 *   POST /token                               code → id_token (checks client id/secret, redirect_uri and PKCE S256)
 *   POST /_fake/next                          sets who signs in next and what to get wrong (JSON, see FakeIdentity)
 *   GET  /_fake/state                         counters (tests)
 *
 * Start it with startFakeOidc() or `pnpm --filter hub fake-oidc` (FAKE_OIDC_PORT, default 4020).
 */

export interface FakeIdentity {
  sub: string;
  email: string;
  email_verified?: boolean | string;
  name?: string;
  /** Google Workspace domain (absent for consumer accounts). */
  hd?: string;
}

/** Faults for the next token: what a broken or hostile provider might send. */
export interface FakeFaults {
  aud?: string | string[];
  iss?: string;
  /** exp this many seconds in the past. */
  expiredBy?: number;
  /** Signed with another key than the published one (same kid). */
  badSignature?: boolean;
  nonce?: string;
  alg?: string;
}

export interface FakeOidcOptions {
  port?: number;
  host?: string;
  clientId: string;
  clientSecret: string;
  /** The issuer the hub is configured with (default the server's own address). */
  issuer?: string;
  /** Where browsers reach /authorize, if not the issuer (docker: the host's address). */
  publicUrl?: string;
  /** Who signs in when nothing was set with /_fake/next. */
  defaultIdentity?: FakeIdentity;
}

interface PendingCode {
  identity: FakeIdentity;
  faults: FakeFaults;
  clientId: string;
  redirectUri: string;
  nonce: string;
  codeChallenge: string;
  used: boolean;
}

export interface FakeOidc {
  url: string;
  issuer: string;
  /** Who signs in next (once), and faults for that token. */
  next(identity: FakeIdentity, faults?: FakeFaults): void;
  counters: { authorize: number; token: number; jwks: number };
  close(): Promise<void>;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function signJwt(header: Record<string, unknown>, payload: Record<string, unknown>, key: KeyObject): string {
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  return `${input}.${b64u(sign("RSA-SHA256", Buffer.from(input), key))}`;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export async function startFakeOidc(opts: FakeOidcOptions): Promise<FakeOidc> {
  const good = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const bad = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...good.publicKey.export({ format: "jwk" }), kid: "fake-1", use: "sig", alg: "RS256" };
  const codes = new Map<string, PendingCode>();
  let queued: { identity: FakeIdentity; faults: FakeFaults } | null = null;
  const counters = { authorize: 0, token: 0, jwks: 0 };
  let issuer = opts.issuer ?? "";
  let publicUrl = opts.publicUrl ?? "";

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://fake");
      if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
        return json(res, 200, {
          issuer,
          authorization_endpoint: `${publicUrl}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "email", "profile"],
          code_challenge_methods_supported: ["plain", "S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        });
      }
      if (req.method === "GET" && url.pathname === "/jwks") {
        counters.jwks += 1;
        return json(res, 200, { keys: [jwk] }, { "cache-control": "public, max-age=3600" });
      }
      if (req.method === "GET" && url.pathname === "/authorize") {
        counters.authorize += 1;
        const p = url.searchParams;
        const redirectUri = p.get("redirect_uri") ?? "";
        if (p.get("client_id") !== opts.clientId || p.get("response_type") !== "code" || !redirectUri) {
          return json(res, 400, { error: "invalid_request" });
        }
        if (p.get("code_challenge_method") !== "S256" || !p.get("code_challenge") || !p.get("nonce") || !p.get("state")) {
          return json(res, 400, { error: "invalid_request", error_description: "PKCE S256, nonce and state are required by this fake" });
        }
        const next = queued ?? (opts.defaultIdentity ? { identity: opts.defaultIdentity, faults: {} } : null);
        queued = null;
        const back = new URL(redirectUri);
        back.searchParams.set("state", p.get("state")!);
        if (!next) {
          back.searchParams.set("error", "access_denied");
        } else {
          const code = b64u(randomBytes(24));
          codes.set(code, {
            identity: next.identity,
            faults: next.faults,
            clientId: opts.clientId,
            redirectUri,
            nonce: p.get("nonce")!,
            codeChallenge: p.get("code_challenge")!,
            used: false,
          });
          back.searchParams.set("code", code);
        }
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (req.method === "POST" && url.pathname === "/token") {
        counters.token += 1;
        const form = new URLSearchParams(await readBody(req));
        const pending = codes.get(form.get("code") ?? "");
        if (!pending || pending.used) return json(res, 400, { error: "invalid_grant" });
        pending.used = true;
        if (form.get("client_id") !== opts.clientId || form.get("client_secret") !== opts.clientSecret) {
          return json(res, 401, { error: "invalid_client" });
        }
        if (form.get("redirect_uri") !== pending.redirectUri || form.get("grant_type") !== "authorization_code") {
          return json(res, 400, { error: "invalid_grant" });
        }
        const challenge = b64u(
          createHash("sha256")
            .update(form.get("code_verifier") ?? "")
            .digest(),
        );
        if (challenge !== pending.codeChallenge) return json(res, 400, { error: "invalid_grant", error_description: "PKCE" });
        const f = pending.faults;
        const now = Math.floor(Date.now() / 1000);
        const claims: Record<string, unknown> = {
          iss: f.iss ?? issuer,
          aud: f.aud ?? opts.clientId,
          azp: opts.clientId,
          sub: pending.identity.sub,
          email: pending.identity.email,
          email_verified: pending.identity.email_verified ?? true,
          ...(pending.identity.name ? { name: pending.identity.name } : {}),
          ...(pending.identity.hd ? { hd: pending.identity.hd } : {}),
          nonce: f.nonce ?? pending.nonce,
          iat: f.expiredBy ? now - f.expiredBy - 3600 : now,
          exp: f.expiredBy ? now - f.expiredBy : now + 3600,
        };
        const idToken = signJwt({ alg: f.alg ?? "RS256", kid: "fake-1", typ: "JWT" }, claims, f.badSignature ? bad.privateKey : good.privateKey);
        return json(res, 200, {
          access_token: b64u(randomBytes(16)),
          token_type: "Bearer",
          expires_in: 3600,
          id_token: idToken,
          scope: "openid email profile",
        });
      }
      if (req.method === "POST" && url.pathname === "/_fake/next") {
        const body = JSON.parse((await readBody(req)) || "{}") as { identity?: FakeIdentity; faults?: FakeFaults };
        if (!body.identity?.sub || !body.identity.email) return json(res, 400, { error: "identity.sub and identity.email are required" });
        queued = { identity: body.identity, faults: body.faults ?? {} };
        return json(res, 200, { ok: true });
      }
      if (req.method === "GET" && url.pathname === "/_fake/state") return json(res, 200, counters);
      return json(res, 404, { error: "not_found" });
    })().catch((err: unknown) => {
      if (!res.headersSent) json(res, 500, { error: String(err) });
    });
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve));
  const own = `http://${opts.host ?? "127.0.0.1"}:${(server.address() as AddressInfo).port}`;
  if (!issuer) issuer = own;
  if (!publicUrl) publicUrl = issuer;
  return {
    url: own,
    issuer,
    next(identity, faults = {}) {
      queued = { identity, faults };
    },
    counters,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
