import {
  GOOGLE_WORKSPACE_SERVICES, type GoogleWorkspaceConnect, type GoogleWorkspaceStatus,
  type CreateConnectorRequest, type GoogleWorkspaceService,
} from "@redaktionen/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { connectors, connectorConnections } from "../db/schema.js";
import { badRequest, conflict, forbidden } from "../lib/errors.js";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import type { UserRow } from "../services/serialize.js";
import { slugFromName } from "./classify.js";
import { guardedFetch, type ConnectorNet } from "./net.js";
import type { ResolvedOAuth } from "./oauth.js";
import type { ConnectorRow } from "./types.js";

export type GoogleClient = NonNullable<GoogleWorkspaceConnect["client"]>;

export function googleService(url: string | null | undefined) {
  return GOOGLE_WORKSPACE_SERVICES.find((s) => url === s.url);
}

function standardService(row: ConnectorRow) {
  const service = googleService(row.url);
  if (!service || row.kind !== "remote" || row.authMode !== "oauth" ||
      row.headerNames.length || row.transport !== "auto" || row.oauth?.scope !== service.scope) return;
  return service;
}

export function googleClient(row: ConnectorRow, key: Buffer): GoogleClient | null {
  if (!row.enabled || !googleService(row.url) || row.kind !== "remote" || row.authMode !== "oauth" ||
      !row.oauth?.clientId || !row.secretsEnc) return null;
  const secret = JSON.parse(decryptSecret(row.secretsEnc, key)).clientSecret;
  return typeof secret === "string" && secret.trim() ? { clientId: row.oauth.clientId, clientSecret: secret } : null;
}

function sameClient(a: GoogleClient, b: GoogleClient) {
  return a.clientId === b.clientId && a.clientSecret === b.clientSecret;
}

/** Never forward a source connector's headers, discovery cache or any person's tokens. */
export function withGoogleClient(input: CreateConnectorRequest, source: ConnectorRow, key: Buffer): CreateConnectorRequest {
  const target = googleService(input.url);
  const client = googleClient(source, key);
  const auth = input.auth;
  if (!target || !client || auth.mode !== "oauth" || input.kind !== "remote" ||
      auth.oauth?.scope !== target.scope || auth.oauth.clientId || auth.oauth.clientSecret ||
      (input.transport ?? "auto") !== "auto" || Object.keys(input.headers ?? {}).length ||
      input.command || auth.secret || auth.headerName || auth.prefix) {
    throw badRequest("Sparade Google-inställningar kan bara användas med en oförändrad Google-mall.");
  }
  return { ...input, auth: { mode: "oauth", oauth: { scope: target.scope, ...client } } };
}

// Google's OAuth web client is common to Workspace. Keep credentials confined to
// Google's OAuth endpoints, including on refresh, irrespective of MCP discovery.
export function googleOAuth(client: GoogleClient, net: ConnectorNet): ResolvedOAuth {
  return {
    authorizationServerUrl: "https://accounts.google.com",
    metadata: {
      issuer: "https://accounts.google.com",
      authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      token_endpoint: "https://oauth2.googleapis.com/token",
      revocation_endpoint: "https://oauth2.googleapis.com/revoke",
      token_endpoint_auth_methods_supported: ["client_secret_post"],
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
    },
    clientInformation: { client_id: client.clientId, client_secret: client.clientSecret },
    state: {}, resource: undefined, changed: false, fetchFn: guardedFetch(net, []),
  };
}

export function scopeFor(rows: ConnectorRow[]) {
  return [...new Set(rows.flatMap((row) => row.oauth!.scope!.split(" ")))].join(" ");
}

export function validSelection(rows: ConnectorRow[], client: GoogleClient, key: Buffer) {
  return rows.every((row) => {
    const current = googleClient(row, key);
    return !!current && !!standardService(row) && sameClient(client, current);
  });
}

export async function workspaceCatalog(db: DbOrTx, userId: string, key: Buffer, redirectUri: string) {
  // For display detect custom paths on a Google server, but never trust a host
  // match for client reuse or sign-in. Prefer Gmail, then the oldest source.
  const rows = await db.select({ row: connectors, status: connectorConnections.status })
    .from(connectors).leftJoin(connectorConnections, and(eq(connectorConnections.connectorId, connectors.id),
      eq(connectorConnections.userId, userId)))
    .where(sql`${connectors.url} like 'https://%mcp.googleapis.com/%'`)
    .orderBy(connectors.createdAt, connectors.id);
  const sources = new Map<string, { name: string; client: GoogleClient }>();
  const byConnector = new Map<string, string>();
  for (const service of GOOGLE_WORKSPACE_SERVICES) {
    for (const { row } of rows) {
      if (row.url !== service.url) continue;
      const client = googleClient(row, key);
      if (!client) continue;
      const id = [...sources].find(([, source]) => sameClient(source.client, client))?.[0] ?? row.id;
      if (!sources.has(id)) sources.set(id, { name: row.name, client });
      byConnector.set(row.id, id);
    }
  }
  const status: GoogleWorkspaceStatus = {
    redirectUri,
    sources: [...sources].map(([id, source]) => ({ id, name: source.name })),
    services: GOOGLE_WORKSPACE_SERVICES.map((s) => {
      const matches = rows.filter(({ row }) => row.url && URL.parse(row.url)?.origin === new URL(s.url).origin);
      const entry = matches.find((e) => e.row.enabled && e.status === "connected") ??
        matches.find((e) => e.row.enabled && standardService(e.row)) ?? matches[0];
      const row = entry?.row;
      const sourceId = row && byConnector.get(row.id);
      return {
        key: s.key, connectorId: row?.id ?? null, sourceId: sourceId ?? null,
        status: !row ? "available" : !row.enabled ? "disabled" : entry?.status === "connected" && googleService(row.url) ? "connected" :
          !standardService(row) || !sourceId || matches.length > 1 ? "custom" : entry?.status ?? "not_connected",
      };
    }),
  };
  return { status, sources, rows };
}

/** Called inside a transaction. Validate the entire selection before creating any apps. */
export async function prepareWorkspace(db: DbOrTx, user: UserRow, input: GoogleWorkspaceConnect, key: Buffer, redirectUri: string) {
  // Serialize only setup, not the browser round trip. Stale double clicks cannot duplicate apps.
  await db.execute(sql`select pg_advisory_xact_lock(hashtext('stringer.google-workspace'))`);
  const { status, sources, rows } = await workspaceCatalog(db, user.id, key, redirectUri);
  const selected = status.services.filter((s) => input.services.includes(s.key));
  if (user.role !== "admin" && (input.client || selected.some((s) => s.status === "available"))) {
    throw forbidden("En administratör behöver lägga till Google-tjänsten först.");
  }
  const client = input.sourceId ? sources.get(input.sourceId)?.client : input.client;
  if (!client || (input.client && sources.size > 0)) throw badRequest("Välj den sparade Google-klienten i Appar.");
  const targets: ConnectorRow[] = [];
  const created: ConnectorRow[] = [];
  for (const service of selected) {
    const spec = GOOGLE_WORKSPACE_SERVICES.find((s) => s.key === service.key)!;
    if (service.status === "available") {
      const row = await createService(db, spec, user.id, client, key);
      created.push(row);
      targets.push(row);
    } else if (service.status === "not_connected" && service.sourceId === input.sourceId) {
      targets.push(rows.find(({ row }) => row.id === service.connectorId)!.row);
    } else {
      throw conflict(`Kontrollera ${spec.name} under Appar. Anslutna, avstängda eller anpassade appar kan inte ersättas här.`);
    }
  }
  return { targets, created, client };
}

async function createService(db: DbOrTx, spec: GoogleWorkspaceService, userId: string, client: GoogleClient, key: Buffer) {
  const [row] = await db.insert(connectors).values({
    slug: slugFromName(spec.name), name: spec.name, description: spec.description,
    iconInitial: spec.initial, iconColor: spec.color, kind: "remote", url: spec.url,
    authMode: "oauth", oauth: { scope: spec.scope, clientId: client.clientId },
    secretsEnc: encryptSecret(JSON.stringify({ clientSecret: client.clientSecret }), key), createdBy: userId,
  }).onConflictDoNothing().returning();
  if (!row) throw conflict(`Namnet eller kortnamnet för ${spec.name} används redan. Kontrollera Kopplingar.`);
  return row;
}

/** Revoking a Google token revokes the whole project's grants, even for
 * separately connected services. Preserve other active accounts in Stringer. */
export async function otherGoogleConnection(db: DbOrTx, row: ConnectorRow, userId: string) {
  if (!googleService(row.url) || !row.oauth?.clientId) return false;
  const others = await db.select({ client: connectors.oauth }).from(connectorConnections)
    .innerJoin(connectors, eq(connectorConnections.connectorId, connectors.id))
    .where(and(eq(connectorConnections.userId, userId), sql`${connectors.id} <> ${row.id}`,
      inArray(connectors.url, GOOGLE_WORKSPACE_SERVICES.map((s) => s.url))));
  const project = (id: string) => id.match(/^(\d+)-.+\.apps\.googleusercontent\.com$/)?.[1] ?? id;
  return others.some(({ client }) => client?.clientId && project(client.clientId) === project(row.oauth!.clientId!));
}
