import { createHash, createPublicKey, type JsonWebKey, type KeyObject, randomBytes, verify } from "node:crypto";

/**
 * M7 (U-01): a small OpenID Connect client for Google's authorization code flow, written against
 * Google's documentation (read 2026-12-06, developers.google.com/identity/openid-connect/openid-connect):
 * - endpoints come from the discovery document `${issuer}/.well-known/openid-configuration`;
 * - the ID token is verified locally: RS256 signature against the keys at `jwks_uri`, `iss` is
 *   https://accounts.google.com or accounts.google.com, `aud` is the client id, `exp` has not passed;
 *   the hub also requires the `nonce` it sent and `email_verified`;
 * - PKCE (S256) and `state` on every request.
 * No token, code or claim is ever logged by this module.
 */

export type OidcFailure =
  | "discovery"
  | "token_exchange"
  | "malformed"
  | "algorithm"
  | "unknown_key"
  | "signature"
  | "issuer"
  | "audience"
  | "expired"
  | "not_yet_valid"
  | "nonce"
  | "claims";

export class OidcError extends Error {
  constructor(
    readonly reason: OidcFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface IdTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  azp?: string;
  exp: number;
  iat?: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean | string;
  /** Google Workspace domain; only present for accounts in a Google Cloud organization. */
  hd?: string;
  name?: string;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

const DISCOVERY_TTL_MS = 60 * 60_000;
const DEFAULT_JWKS_TTL_MS = 60 * 60_000;
/** A token whose kid is unknown makes the keys be fetched again, at most this often. */
const JWKS_REFETCH_MIN_MS = 60_000;
/** Allowed clock difference for exp/iat. */
const SKEW_S = 60;

export function base64url(buf: Buffer): string {
  return buf.toString("base64url");
}

export function randomUrlToken(bytes = 32): string {
  return base64url(randomBytes(bytes));
}

/** PKCE S256: the challenge for a verifier. */
export function pkceChallenge(verifier: string): string {
  return base64url(createHash("sha256").update(verifier).digest());
}

/** Accepted `iss` values: the configured issuer, and for Google also the scheme-less form (Google's documentation). */
export function acceptedIssuers(issuer: string): string[] {
  const out = [issuer];
  if (issuer === "https://accounts.google.com") out.push("accounts.google.com");
  return out;
}

export class OidcClient {
  private discovery: { value: Discovery; at: number } | null = null;
  private keys: { byKid: Map<string, KeyObject>; until: number; fetchedAt: number } | null = null;

  constructor(
    private readonly opts: {
      issuer: string;
      clientId: string;
      clientSecret: string;
      redirectUri: string;
      fetch?: typeof fetch;
      now?: () => number;
    },
  ) {}

  private get fetch(): typeof fetch {
    return this.opts.fetch ?? fetch;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  async config(): Promise<Discovery> {
    if (this.discovery && this.now() - this.discovery.at < DISCOVERY_TTL_MS) return this.discovery.value;
    let doc: Discovery;
    try {
      const res = await this.fetch(`${this.opts.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      doc = (await res.json()) as Discovery;
    } catch (err) {
      throw new OidcError("discovery", `Kunde inte läsa inloggningstjänstens inställningar (${(err as Error).message}).`);
    }
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
      throw new OidcError("discovery", "Inloggningstjänstens inställningar saknar adresser.");
    }
    this.discovery = { value: doc, at: this.now() };
    return doc;
  }

  /** The address the browser is sent to. */
  async authorizationUrl(p: { state: string; nonce: string; codeVerifier: string }): Promise<string> {
    const doc = await this.config();
    const url = new URL(doc.authorization_endpoint);
    url.searchParams.set("client_id", this.opts.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("redirect_uri", this.opts.redirectUri);
    url.searchParams.set("state", p.state);
    url.searchParams.set("nonce", p.nonce);
    url.searchParams.set("code_challenge", pkceChallenge(p.codeVerifier));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("prompt", "select_account");
    return url.toString();
  }

  /** Exchanges the code for tokens and returns the verified ID token's claims. */
  async finish(p: { code: string; codeVerifier: string; nonce: string }): Promise<IdTokenClaims> {
    const doc = await this.config();
    let idToken: string;
    try {
      const res = await this.fetch(doc.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          code: p.code,
          client_id: this.opts.clientId,
          client_secret: this.opts.clientSecret,
          redirect_uri: this.opts.redirectUri,
          grant_type: "authorization_code",
          code_verifier: p.codeVerifier,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res.json().catch(() => ({}))) as { id_token?: unknown };
      if (!res.ok || typeof body.id_token !== "string") throw new Error(`HTTP ${res.status}`);
      idToken = body.id_token;
    } catch (err) {
      throw new OidcError("token_exchange", `Inloggningstjänsten godtog inte koden (${(err as Error).message}).`);
    }
    return this.verifyIdToken(idToken, p.nonce);
  }

  async verifyIdToken(token: string, nonce: string): Promise<IdTokenClaims> {
    const parts = token.split(".");
    if (parts.length !== 3) throw new OidcError("malformed", "ID-token har fel form.");
    let header: { alg?: string; kid?: string };
    let claims: IdTokenClaims;
    try {
      header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")) as typeof header;
      claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as IdTokenClaims;
    } catch {
      throw new OidcError("malformed", "ID-token går inte att läsa.");
    }
    if (header.alg !== "RS256") throw new OidcError("algorithm", "ID-token är inte signerad med RS256.");
    const key = await this.key(header.kid);
    const ok = verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, "base64url"));
    if (!ok) throw new OidcError("signature", "ID-tokens signatur stämmer inte.");

    if (typeof claims.iss !== "string" || !acceptedIssuers(this.opts.issuer).includes(claims.iss)) {
      throw new OidcError("issuer", "ID-token kommer från fel utfärdare.");
    }
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(this.opts.clientId)) throw new OidcError("audience", "ID-token är inte utfärdad till den här appen.");
    if (aud.length > 1 && claims.azp !== this.opts.clientId) throw new OidcError("audience", "ID-token är inte utfärdad till den här appen.");
    const nowS = Math.floor(this.now() / 1000);
    if (typeof claims.exp !== "number" || claims.exp + SKEW_S < nowS) throw new OidcError("expired", "ID-token har gått ut.");
    if (typeof claims.iat === "number" && claims.iat - SKEW_S > nowS) throw new OidcError("not_yet_valid", "ID-token är utfärdad i framtiden.");
    if (!claims.nonce || claims.nonce !== nonce) throw new OidcError("nonce", "ID-token hör inte till den här inloggningen.");
    if (typeof claims.sub !== "string" || !claims.sub) throw new OidcError("claims", "ID-token saknar användar-id.");
    return claims;
  }

  private async key(kid: string | undefined): Promise<KeyObject> {
    const fresh = this.keys && this.now() < this.keys.until;
    let found = kid && fresh ? this.keys!.byKid.get(kid) : undefined;
    if (found) return found;
    // Unknown kid (Google rotated its keys) or stale cache: fetch again, but not in a tight loop.
    if (!this.keys || !fresh || this.now() - this.keys.fetchedAt >= JWKS_REFETCH_MIN_MS) await this.loadKeys();
    found = kid ? this.keys?.byKid.get(kid) : this.keys && this.keys.byKid.size === 1 ? [...this.keys.byKid.values()][0] : undefined;
    if (!found) throw new OidcError("unknown_key", "ID-token är signerad med en okänd nyckel.");
    return found;
  }

  private async loadKeys(): Promise<void> {
    const doc = await this.config();
    let body: { keys?: (JsonWebKey & { kid?: string; use?: string })[] };
    let maxAge = DEFAULT_JWKS_TTL_MS;
    try {
      const res = await this.fetch(doc.jwks_uri, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const cc = res.headers.get("cache-control") ?? "";
      const m = cc.match(/max-age=(\d+)/);
      if (m) maxAge = Math.min(Number(m[1]) * 1000, 24 * 3600_000);
      body = (await res.json()) as typeof body;
    } catch (err) {
      throw new OidcError("discovery", `Kunde inte hämta inloggningstjänstens nycklar (${(err as Error).message}).`);
    }
    const byKid = new Map<string, KeyObject>();
    for (const jwk of body.keys ?? []) {
      if (jwk.kty !== "RSA" || (jwk.use && jwk.use !== "sig") || !jwk.kid) continue;
      try {
        byKid.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
      } catch {
        // an unusable key is skipped
      }
    }
    this.keys = { byKid, until: this.now() + maxAge, fetchedAt: this.now() };
  }
}
