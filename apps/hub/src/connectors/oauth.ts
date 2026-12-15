import {
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { ConnectorOAuthState } from "../db/schema.js";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import {
  type ConnectorNet,
  ConnectorNetError,
  checkBrowserUrl,
  checkPublishedUrl,
  guardedFetch,
  hostScope,
} from "./net.js";
import type { ConnectorRow } from "./types.js";

/**
 * OAuth 2.1 for remote connectors, built from the SDK's helpers: discovery (protected
 * resource metadata → authorization server metadata), dynamic client registration when the
 * server offers it, authorization code + PKCE (S256), refresh. The hub is the OAuth client;
 * each person's tokens are stored encrypted per (connector, person).
 */

export class OAuthSetupError extends Error {
  /** The provider's own error code, when the provider answered with one (web-API style token endpoints). */
  readonly providerCode: string | null;
  constructor(message: string, providerCode: string | null = null) {
    super(message);
    this.name = "OAuthSetupError";
    this.providerCode = providerCode;
  }
}

/** The provider refuses the app itself: client id, secret, redirect address or scopes. An admin must fix it. */
export class OAuthClientRejectedError extends OAuthSetupError {
  constructor(message: string, providerCode: string | null = null) {
    super(message, providerCode);
    this.name = "OAuthClientRejectedError";
  }
}

/** Every OAuth request (discovery, registration, tokens) gives up after this long. */
export const OAUTH_FETCH_TIMEOUT_MS = 15_000;

/** Wraps a fetch so that every request is aborted after `ms`, also when the caller passes its own signal. */
export function withTimeout(inner: typeof fetch, ms: number): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const timeout = AbortSignal.timeout(ms);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return inner(input, { ...init, signal });
  }) as typeof fetch;
}

/**
 * Error codes by which the provider says the refresh token (or the client) is no longer good:
 * only a new sign-in helps. The web-API spellings (Slack) are included.
 */
const REFRESH_REJECTED_CODES = new Set([
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
  "invalid_refresh_token",
  "invalid_client_id",
  "bad_client_secret",
]);

/**
 * True when a failed refresh means the sign-in is gone. Everything else (5xx, HTML pages,
 * temporarily_unavailable, rate limits, timeouts, DNS and network failures) is transient:
 * the connection stays and the next call tries again.
 */
export function isRefreshRejected(err: unknown): boolean {
  if (err instanceof OAuthError) return REFRESH_REJECTED_CODES.has(err.errorCode);
  if (err instanceof OAuthSetupError) return err.providerCode !== null && REFRESH_REJECTED_CODES.has(err.providerCode);
  return false;
}

export interface ResolvedOAuth {
  authorizationServerUrl: string;
  metadata: AuthorizationServerMetadata | undefined;
  resource: URL | undefined;
  clientInformation: OAuthClientInformationMixed;
  /** Updated oauthState to persist (discovery cache, registration). */
  state: ConnectorOAuthState;
  changed: boolean;
  /** Fetch for every OAuth request: guarded when the connector is on a public address. */
  fetchFn: typeof fetch;
}

const PUBLISHED_ENDPOINTS = [
  ["authorization_endpoint", "inloggningssidan"],
  ["token_endpoint", "tokenadressen"],
  ["registration_endpoint", "registreringsadressen"],
  ["revocation_endpoint", "återkallningsadressen"],
] as const;

/**
 * Asks the server without signing in and reads, from its 401, the address of its sign-in details
 * (WWW-Authenticate: Bearer resource_metadata=…). Undefined when the server gives none, does not answer, or
 * gives an address that is not acceptable.
 */
async function advertisedResourceMetadata(
  url: string,
  fetchFn: typeof fetch,
  acceptable: (advertised: URL) => Promise<unknown>,
): Promise<URL | undefined> {
  try {
    const res = await fetchFn(url, initializeRequest());
    await res.body?.cancel().catch(() => undefined);
    if (res.status !== 401) return undefined;
    const advertised = extractWWWAuthenticateParams(res).resourceMetadataUrl;
    // An address the hub may not call is left unused: the standard addresses are tried instead, as before.
    if (advertised) await acceptable(advertised);
    return advertised;
  } catch {
    return undefined;
  }
}

/**
 * Discovers the authorization server and makes sure the hub has a client there.
 * Discovery is cached on the connector; `fresh` forces a new lookup.
 */
export async function resolveOAuth(
  connector: ConnectorRow,
  opts: { key: Buffer; redirectUri: string; clientSecret: string | null; net: ConnectorNet; fresh?: boolean },
): Promise<ResolvedOAuth> {
  if (!connector.url) throw new OAuthSetupError("Kopplingen saknar adress.");
  const state: ConnectorOAuthState = { ...(connector.oauthState ?? {}) };
  let changed = false;
  // A connector on a public address may only make the hub call public https addresses.
  const strict = (await hostScope(new URL(connector.url), opts.net)) === "public";
  const violations: Error[] = [];
  // Always with a time limit: a hung request must not leave a refresh (cached per connection) hanging.
  const fetchFn = withTimeout(strict ? guardedFetch(opts.net, violations) : fetch, OAUTH_FETCH_TIMEOUT_MS);
  const refuse = (err: unknown): never => {
    if (err instanceof ConnectorNetError) throw new OAuthSetupError(err.message);
    throw err;
  };

  if (opts.fresh || !state.authorizationServerUrl) {
    let info;
    try {
      // The server's own 401 says where its sign-in details are (RFC 9728); without it only the standard
      // addresses are tried, and a server under a path (…/functions/v1/mcp) is then not found.
      const resourceMetadataUrl = await advertisedResourceMetadata(connector.url, fetchFn, async (advertised) => {
        if (strict) await checkPublishedUrl(advertised.href, "inloggningsuppgifterna", opts.net);
      });
      info = await discoverOAuthServerInfo(connector.url, { fetchFn, ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}) });
    } catch (err) {
      if (violations[0]) refuse(violations[0]);
      throw new OAuthSetupError(`Kunde inte läsa serverns inloggningsuppgifter: ${(err as Error).message}`);
    }
    state.authorizationServerUrl = info.authorizationServerUrl;
    state.metadata = info.authorizationServerMetadata as Record<string, unknown> | undefined;
    // RFC 8707: only send `resource` when the server publishes protected-resource metadata.
    state.resource = info.resourceMetadata?.resource ?? null;
    changed = true;
    // Discovery swallows some failed lookups (then falls back): a refused address still counts.
    if (violations[0]) refuse(violations[0]);
  }
  if (strict) {
    // Checked on every use, also for cached metadata: DNS can change.
    await checkPublishedUrl(state.authorizationServerUrl!, "inloggningsservern", opts.net).catch(refuse);
    const published = (state.metadata ?? {}) as Record<string, unknown>;
    for (const [field, what] of PUBLISHED_ENDPOINTS) {
      const value = published[field];
      if (typeof value === "string") await checkPublishedUrl(value, what, opts.net).catch(refuse);
    }
  }
  const metadata = state.metadata as AuthorizationServerMetadata | undefined;
  const resource = state.resource ? new URL(state.resource) : undefined;

  let clientInformation: OAuthClientInformationMixed;
  const configured = connector.oauth?.clientId ?? null;
  if (configured) {
    clientInformation = { client_id: configured, ...(opts.clientSecret ? { client_secret: opts.clientSecret } : {}) };
  } else {
    let reg = state.registered;
    if (!reg || reg.redirectUri !== opts.redirectUri) {
      if (!metadata?.registration_endpoint) {
        throw new OAuthSetupError(
          "Servern erbjuder inte automatisk registrering av klienter. En admin behöver ange klient-id (och ev. klienthemlighet) för kopplingen.",
        );
      }
      let full;
      try {
        full = await registerClient(state.authorizationServerUrl!, {
          metadata,
          fetchFn,
          clientMetadata: {
            client_name: "Stringer",
            redirect_uris: [opts.redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "client_secret_post",
            ...(connector.oauth?.scope ? { scope: connector.oauth.scope } : {}),
          },
        });
      } catch (err) {
        if (violations[0]) refuse(violations[0]);
        throw new OAuthSetupError(`Registreringen hos servern misslyckades: ${(err as Error).message}`);
      }
      reg = {
        clientId: full.client_id,
        clientSecretEnc: full.client_secret ? encryptSecret(full.client_secret, opts.key) : null,
        redirectUri: opts.redirectUri,
        registeredAt: new Date().toISOString(),
        authMethod: full.token_endpoint_auth_method ?? (full.client_secret ? "client_secret_post" : "none"),
      };
      state.registered = reg;
      changed = true;
    }
    // The secret is sent the way the client was registered: a strict server (Supabase) refuses any other way,
    // and left to itself the library picks HTTP Basic whenever the server lists it.
    clientInformation = {
      client_id: reg.clientId,
      ...(reg.clientSecretEnc ? { client_secret: decryptSecret(reg.clientSecretEnc, opts.key) } : {}),
      ...(reg.authMethod ? { token_endpoint_auth_method: reg.authMethod } : {}),
    } as OAuthClientInformationMixed;
  }
  return { authorizationServerUrl: state.authorizationServerUrl!, metadata, resource, clientInformation, state, changed, fetchFn };
}

export async function buildAuthorizationUrl(
  o: ResolvedOAuth,
  opts: { redirectUri: string; scope: string | null; state: string },
): Promise<{ authorizationUrl: URL; codeVerifier: string }> {
  const started = await startAuthorization(o.authorizationServerUrl, {
    metadata: o.metadata,
    clientInformation: o.clientInformation,
    redirectUrl: opts.redirectUri,
    state: opts.state,
    ...(opts.scope ? { scope: opts.scope } : {}),
    ...(o.resource ? { resource: o.resource } : {}),
  });
  try {
    checkBrowserUrl(started.authorizationUrl);
  } catch (err) {
    throw new OAuthSetupError((err as Error).message);
  }
  addProviderParams(started.authorizationUrl, o.authorizationServerUrl);
  return started;
}

/**
 * Provider quirks on the sign-in URL. Google hands out a refresh token only with
 * access_type=offline, and again on a later sign-in only with prompt=consent: without them a
 * Google connection dies when the first access token expires (one hour). select_account makes Google ask
 * which account every time: a person who connects a second account (the newsroom's mailbox beside their own)
 * is otherwise sent straight into the account the browser happens to be signed in to.
 */
export function addProviderParams(authorizationUrl: URL, authorizationServerUrl: string): void {
  const host = new URL(authorizationServerUrl).hostname;
  if (host === "accounts.google.com") {
    authorizationUrl.searchParams.set("access_type", "offline");
    authorizationUrl.searchParams.set("prompt", "select_account consent");
  }
}

export async function exchangeCode(
  o: ResolvedOAuth,
  opts: { code: string; codeVerifier: string; redirectUri: string },
): Promise<OAuthTokens> {
  return exchangeAuthorization(o.authorizationServerUrl, {
    metadata: o.metadata,
    clientInformation: o.clientInformation,
    authorizationCode: opts.code,
    codeVerifier: opts.codeVerifier,
    redirectUri: opts.redirectUri,
    fetchFn: webApiTokenResponses(o.fetchFn),
    ...(o.resource ? { resource: o.resource } : {}),
  });
}

export async function refreshTokens(o: ResolvedOAuth, refreshToken: string): Promise<OAuthTokens> {
  return refreshAuthorization(o.authorizationServerUrl, {
    metadata: o.metadata,
    clientInformation: o.clientInformation,
    refreshToken,
    fetchFn: webApiTokenResponses(o.fetchFn),
    ...(o.resource ? { resource: o.resource } : {}),
  });
}

/**
 * Token endpoints in the style of a web API (Slack's oauth.v2.user.access): HTTP 200 with an
 * `ok` flag, errors as `{ ok: false, error: "<code>" }`, and the user token either at the top
 * level or under `authed_user`. Such a response becomes a standard OAuth token response, or a
 * clear error. Recognised by its shape, not its host; every other response passes untouched.
 */
export function webApiTokenResponses(inner: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await inner(input, init);
    if (res.status !== 200 || !(res.headers.get("content-type") ?? "").includes("json")) return res;
    const text = await res.text();
    const again = (body: string) =>
      new Response(body, { status: res.status, statusText: res.statusText, headers: { "content-type": "application/json" } });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return again(text);
    }
    if (!body || typeof body !== "object" || typeof (body as { ok?: unknown }).ok !== "boolean") return again(text);
    const b = body as Record<string, unknown>;
    if (b.ok === false) throw webApiTokenError(b.error);
    // The user token: top level (oauth.v2.user.access) or under authed_user (oauth.v2.access).
    const user = b.authed_user && typeof b.authed_user === "object" ? (b.authed_user as Record<string, unknown>) : null;
    const src = typeof b.access_token === "string" ? b : user && typeof user.access_token === "string" ? user : null;
    if (!src) throw new OAuthSetupError("Tjänsten svarade utan någon användartoken. Kontrollera att kopplingen ber om användarbehörigheter.");
    const tokens: Record<string, unknown> = {
      access_token: src.access_token,
      // Slack has sent both "Bearer" and "user"; the hub always sends the token as Bearer.
      token_type: typeof src.token_type === "string" ? src.token_type : "Bearer",
    };
    for (const k of ["refresh_token", "expires_in", "scope"] as const) if (src[k] !== undefined && src[k] !== null) tokens[k] = src[k];
    return again(JSON.stringify(tokens));
  };
}

const WEB_API_CLIENT_ERRORS: Record<string, string> = {
  bad_client_secret: "Klienthemligheten stämmer inte.",
  invalid_client_id: "Klient-id:t stämmer inte.",
  invalid_client: "Klient-id eller klienthemlighet stämmer inte.",
  bad_redirect_uri: "Omdirigeringsadressen är inte registrerad i appen (OAuth & Permissions → Redirect URLs).",
  no_user_scopes: "Kopplingen ber inte om några användarbehörigheter (scope).",
  invalid_scope: "Någon av behörigheterna (scope) finns inte eller är inte tillagd i appen.",
};
const WEB_API_USER_ERRORS: Record<string, string> = {
  invalid_code: "Inloggningskoden gick inte att använda. Logga in igen.",
  code_already_used: "Inloggningskoden var redan använd. Logga in igen.",
  invalid_code_verifier: "Inloggningen kunde inte bekräftas (PKCE). Logga in igen.",
  invalid_refresh_token: "Inloggningen har gått ut eller dragits tillbaka. Logga in igen.",
  invalid_grant_type: "Tjänsten godtar inte den här typen av inloggning.",
};

function webApiTokenError(raw: unknown): Error {
  const code = typeof raw === "string" ? raw.replace(/[^a-z0-9_.-]/gi, "").slice(0, 60) : "";
  const shown = code || "okänt fel";
  if (code === "ratelimited") {
    // Not a rejection: the connection stays and the next attempt may succeed.
    return new Error(`Tjänsten begränsar antalet inloggningsanrop just nu (${shown}). Försök igen om en stund.`);
  }
  const client = WEB_API_CLIENT_ERRORS[code];
  if (client) return new OAuthClientRejectedError(`Tjänsten godtog inte appen (${shown}): ${client} Be en admin kontrollera kopplingen.`, code || null);
  return new OAuthSetupError(`Tjänsten nekade inloggningen (${shown}). ${WEB_API_USER_ERRORS[code] ?? "Logga in igen."}`, code || null);
}

/** Best effort (RFC 7009): tells the server to forget a token. Never throws. */
export async function revokeToken(o: ResolvedOAuth, token: string, hint: "refresh_token" | "access_token"): Promise<void> {
  const endpoint = (o.metadata as { revocation_endpoint?: string } | undefined)?.revocation_endpoint;
  if (!endpoint) return;
  const body = new URLSearchParams({ token, token_type_hint: hint, client_id: o.clientInformation.client_id });
  if (o.clientInformation.client_secret) body.set("client_secret", o.clientInformation.client_secret);
  try {
    await o.fetchFn(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // The tokens are deleted locally either way.
  }
}

function initializeRequest(): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 0, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Stringer", version: "1" } },
    }),
  };
}

/** Admin-initiated probe only. No credentials, registration, tool calls or metadata fetch.
 * A bare Bearer challenge is ambiguous; a successful initialize doesn't guarantee anonymous tools. */
export async function authHint(raw: string, net: ConnectorNet): Promise<"oauth" | "key" | "unknown"> {
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return "unknown";
  try {
    const res = await withTimeout(guardedFetch(net, []), 5000)(url, initializeRequest());
    await res.body?.cancel().catch(() => undefined);
    if (res.status !== 401) return "unknown";
    const auth = res.headers.get("www-authenticate") ?? "";
    if (/^api[-_]?key(?:\s|$)/i.test(auth)) return "key";
    if (/^bearer\s/i.test(auth) && extractWWWAuthenticateParams(res).resourceMetadataUrl?.protocol === "https:") return "oauth";
  } catch {
    // Never echo a URL, a response body or headers into the form.
  }
  return "unknown";
}
