import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { ConnectorOAuthState } from "../db/schema.js";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import type { ConnectorRow } from "./types.js";

/**
 * OAuth 2.1 for remote connectors, built from the SDK's helpers: discovery (protected
 * resource metadata → authorization server metadata), dynamic client registration when the
 * server offers it, authorization code + PKCE (S256), refresh. The hub is the OAuth client;
 * each person's tokens are stored encrypted per (connector, person).
 */

export class OAuthSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OAuthSetupError";
  }
}

export interface ResolvedOAuth {
  authorizationServerUrl: string;
  metadata: AuthorizationServerMetadata | undefined;
  resource: URL | undefined;
  clientInformation: OAuthClientInformationMixed;
  /** Updated oauthState to persist (discovery cache, registration). */
  state: ConnectorOAuthState;
  changed: boolean;
}

/**
 * Discovers the authorization server and makes sure the hub has a client there.
 * Discovery is cached on the connector; `fresh` forces a new lookup.
 */
export async function resolveOAuth(
  connector: ConnectorRow,
  opts: { key: Buffer; redirectUri: string; clientSecret: string | null; fresh?: boolean },
): Promise<ResolvedOAuth> {
  if (!connector.url) throw new OAuthSetupError("Kopplingen saknar adress.");
  const state: ConnectorOAuthState = { ...(connector.oauthState ?? {}) };
  let changed = false;

  if (opts.fresh || !state.authorizationServerUrl) {
    let info;
    try {
      info = await discoverOAuthServerInfo(connector.url);
    } catch (err) {
      throw new OAuthSetupError(`Kunde inte läsa serverns inloggningsuppgifter: ${(err as Error).message}`);
    }
    state.authorizationServerUrl = info.authorizationServerUrl;
    state.metadata = info.authorizationServerMetadata as Record<string, unknown> | undefined;
    // RFC 8707: only send `resource` when the server publishes protected-resource metadata.
    state.resource = info.resourceMetadata?.resource ?? null;
    changed = true;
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
          clientMetadata: {
            client_name: "Redaktionen",
            redirect_uris: [opts.redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "client_secret_post",
            ...(connector.oauth?.scope ? { scope: connector.oauth.scope } : {}),
          },
        });
      } catch (err) {
        throw new OAuthSetupError(`Registreringen hos servern misslyckades: ${(err as Error).message}`);
      }
      reg = {
        clientId: full.client_id,
        clientSecretEnc: full.client_secret ? encryptSecret(full.client_secret, opts.key) : null,
        redirectUri: opts.redirectUri,
        registeredAt: new Date().toISOString(),
      };
      state.registered = reg;
      changed = true;
    }
    clientInformation = {
      client_id: reg.clientId,
      ...(reg.clientSecretEnc ? { client_secret: decryptSecret(reg.clientSecretEnc, opts.key) } : {}),
    };
  }
  return { authorizationServerUrl: state.authorizationServerUrl!, metadata, resource, clientInformation, state, changed };
}

export async function buildAuthorizationUrl(
  o: ResolvedOAuth,
  opts: { redirectUri: string; scope: string | null; state: string },
): Promise<{ authorizationUrl: URL; codeVerifier: string }> {
  return startAuthorization(o.authorizationServerUrl, {
    metadata: o.metadata,
    clientInformation: o.clientInformation,
    redirectUrl: opts.redirectUri,
    state: opts.state,
    ...(opts.scope ? { scope: opts.scope } : {}),
    ...(o.resource ? { resource: o.resource } : {}),
  });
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
    ...(o.resource ? { resource: o.resource } : {}),
  });
}

export async function refreshTokens(o: ResolvedOAuth, refreshToken: string): Promise<OAuthTokens> {
  return refreshAuthorization(o.authorizationServerUrl, {
    metadata: o.metadata,
    clientInformation: o.clientInformation,
    refreshToken,
    ...(o.resource ? { resource: o.resource } : {}),
  });
}

/** Best effort (RFC 7009): tells the server to forget a token. Never throws. */
export async function revokeToken(o: ResolvedOAuth, token: string, hint: "refresh_token" | "access_token"): Promise<void> {
  const endpoint = (o.metadata as { revocation_endpoint?: string } | undefined)?.revocation_endpoint;
  if (!endpoint) return;
  const body = new URLSearchParams({ token, token_type_hint: hint, client_id: o.clientInformation.client_id });
  if (o.clientInformation.client_secret) body.set("client_secret", o.clientInformation.client_secret);
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // The tokens are deleted locally either way.
  }
}
