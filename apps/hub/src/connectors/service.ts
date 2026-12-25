import { AsyncLocalStorage } from "node:async_hooks";
import { collectReceipt } from "../gateway/collect.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { ErrorCode, McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type {
  AcceptConnectorToolsResponse,
  ActionCategory,
  AdminConnector,
  AnyActivityEventType,
  BotConnector,
  ConnectionStatus,
  Connector,
  ConnectorAccess,
  ConnectorWriteRule,
  ConnectorAuthMode,
  ConnectorTool,
  ConnectorUsageResponse,
  CreateConnectorRequest,
  GoogleWorkspaceConnect,
  GoogleWorkspaceStatus,
  ReviewConnectorToolRequest,
  ToolCallErrorCode,
  UpdateConnectorRequest,
} from "@redaktionen/shared";
import { and, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import {
  botConnectors,
  bots,
  connectorConnections,
  connectorOAuthStates,
  connectors,
  type ConnectorSecrets,
  connectorTools,
  connectorTriggerSources,
  messages,
  toolRules,
  users,
} from "../db/schema.js";
import { type RegisteredTool, type ToolContext, ToolError, type ToolOutput } from "../gateway/types.js";
import { editorialOperation, editorialReceipt } from "../gateway/editorial.js";
import { decryptSecret, encryptSecret, randomToken, sha256 } from "../lib/crypto.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { iso, isoOrNull, within } from "../lib/time.js";
import { logActivity } from "../services/activity.js";
import { type ConnectorNet, ConnectorNetError, checkConnectorUrl, defaultConnectorNet } from "./net.js";
import { publishBot } from "../services/bots.js";
import { insertMessageRow, publishMessageCreated } from "../services/messages.js";
import type { BotRow, UserRow } from "../services/serialize.js";
import {
  accessAllows,
  cleanJson,
  cleanText,
  effectiveClassification,
  modelToolName,
  slugFromName,
  suggestFromAnnotations,
  toolContentHash,
} from "./classify.js";
import {
  buildAuthorizationUrl,
  exchangeCode,
  isRefreshRejected,
  OAuthClientRejectedError,
  OAuthSetupError,
  refreshTokens,
  resolveOAuth,
  revokeToken,
} from "./oauth.js";
import { type CredentialOpts, describeError, isConnectionError, McpPool } from "./pool.js";
import { cap, formatToolResult } from "./result.js";
import { compileSchema, type SchemaIssue } from "./validation.js";
import { expandFileRefs, fileArgHint, hasFileRefs } from "./file-args.js";
import { bildReceipt } from "./bildnotisen.js";
import {
  type ConnectionRow,
  type ConnectorRow,
  type ConnectorToolRow,
  ConnectorUnavailableError,
  NeedsAuthError,
} from "./types.js";
import { isForbidden } from "../gateway/rules.js";
import {
  googleClient, googleOAuth, googleService, otherGoogleConnection, prepareWorkspace, scopeFor,
  validSelection, withGoogleClient, workspaceCatalog,
} from "./google-workspace.js";

const OAUTH_STATE_TTL_MS = 10 * 60_000;
/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 30_000;
const DEFAULT_COLOR = "#4f46e5";
/** Headers the hub or the transport own; an admin cannot set them. */
const RESERVED_HEADERS = /^(host|content-length|content-type|connection|transfer-encoding|accept|cookie|mcp-.*|last-event-id)$/i;

export const NEEDS_AUTH_MESSAGE = "Inloggningen har gått ut eller återkallats. Koppla om kontot.";
export const PENDING_SIGNIN_MESSAGE = "Inloggningen påbörjades men har inte slutförts.";

type Actor = { type: "user"; user: UserRow } | { type: "system" };

/** The provider will not refresh the token (no refresh token, or it was rejected): a new sign-in is needed. */
class RefreshRejected extends Error {}

/** Speed (warm-up): at most one per bot in this window, and this many bots' warm-ups at a time. */
const WARM_INTERVAL_MS = 60_000;
const WARM_MAX_CONCURRENT = 4;

// Never replay a known mutation, even when both the remote annotations and
// the saved classification are wrong. Some have no editorialOperation.
const NON_REPLAYABLE_TOOLS = new Set([
  "create_post", "edit_published_post", "replace_post_image", "unpublish_post", "hide_comment",
  "add_finding", "add_source", "set_source_enabled", "set_status", "upload_image",
  "article_create", "article_update", "article_publish", "error_report_update",
  "create_article", "update_article", "publish_article", "set_front_page", "create_draft",
]);

/** The current reviewed definition and classification must agree that this is a read. */
function verifiedRemoteRead(connector: ConnectorRow, row: ConnectorToolRow, toolClass: string,
  operation: ReturnType<typeof editorialOperation>): boolean {
  return connector.kind === "remote" && toolClass === "read" && !row.categories.length &&
    row.reviewed && !!row.reviewedHash && row.contentHash === row.reviewedHash &&
    row.annotations.destructiveHint !== true && row.annotations.readOnlyHint === true &&
    !NON_REPLAYABLE_TOOLS.has(row.name.toLowerCase()) &&
    row.annotations.idempotentHint !== false && suggestFromAnnotations(row.annotations, row.name).toolClass === "read" &&
    (!operation || operation.endsWith(".inspect") || operation.endsWith(".read"));
}

/** Notisen Relay personal keys are assigned explicitly per bot, even with auto-access on. */
function autoAccessEligible(row: Pick<ConnectorRow, "kind" | "authMode" | "url">): boolean {
  if (row.kind !== "remote" || row.authMode !== "user_secret" || !row.url) return true;
  const href = URL.parse(row.url)?.href;
  return href !== "https://relay.notisen.se/mcp" && href !== "https://relay.notisen.se/mcp/";
}

/**
 * Connectors: admin configuration, each person's connection (keys and OAuth tokens), tool
 * sync and review, per-bot access, and the connector tools handed to the gateway.
 */
export class ConnectorService {
  readonly pool: McpPool;
  private readonly refreshing = new Map<string, Promise<void>>();
  private readonly syncing = new Map<string, Promise<unknown>>();
  private readonly discoveryRevision = new AsyncLocalStorage<string>();
  private discoveryTimer?: NodeJS.Timeout;
  private discovery?: Promise<void>;
  private discoveryStopped = false;
  /** Speed: when each bot's connectors were last warmed (in memory; a restart only allows one more). */
  private readonly warmedAt = new Map<string, number>();
  private warmRunning = 0;
  private readonly validator = new AjvJsonSchemaValidator();
  /** Resolver and transport for the SSRF rules; tests inject their own. */
  private readonly net: ConnectorNet;

  constructor(private readonly app: AppContext) {
    this.net = { ...defaultConnectorNet, ...app.config.connectors.net };
    const discoverAsCreator = (row: ConnectorRow) => {
      if (row.slug !== "leif" || row.authMode !== "user_secret") return false;
      // One account's catalog may be narrower than the creator's. Its
      // notification is only a wake-up, never an authoritative tool list.
      void this.discoverLeifTools();
      return true;
    };
    this.pool = new McpPool(app.config.connectors, {
      loadConnector: async (id) => {
        const revision = this.discoveryRevision.getStore();
        if (!revision) return this.load(id);
        // The pool reloads the destination before it opens a session. A
        // concurrent configuration change must not redirect this probe.
        const [current] = await this.leifTarget(this.app.db);
        if (this.discoveryStopped || current?.revision !== revision || current.row.id !== id) {
          throw new ConnectorUnavailableError("Kopplingen ändrades under kontrollen.");
        }
        return current.row;
      },
      credentials: (c, userId, opts) => this.credentials(c, userId, opts),
      onUnauthorized: (c, userId, retried, opts) => this.onUnauthorized(c, userId, retried, opts),
      onToolsInvalidated: discoverAsCreator,
      onToolsChanged: (connectorId, _userId, tools) => {
        this.load(connectorId)
          .then((c) => {
            if (!discoverAsCreator(c)) return this.applyToolList(c, tools, { type: "system" });
          })
          .catch((err) => console.error("tool list update failed", err));
      },
      onTransportDetected: (connectorId, transport) => {
        this.app.db
          .update(connectors)
          .set({ detectedTransport: transport })
          .where(eq(connectors.id, connectorId))
          .catch(() => undefined);
      },
    });
  }

  private get key(): Buffer {
    return this.app.config.secretsKey;
  }

  // ---------------------------------------------------------------- loading and views

  async load(id: string): Promise<ConnectorRow> {
    const [row] = await this.app.db.select().from(connectors).where(eq(connectors.id, id));
    if (!row) throw notFound("Kopplingen");
    return row;
  }

  secrets(row: ConnectorRow): ConnectorSecrets {
    return row.secretsEnc ? (JSON.parse(decryptSecret(row.secretsEnc, this.key)) as ConnectorSecrets) : {};
  }

  private encSecrets(s: ConnectorSecrets): string | null {
    const clean = Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== null));
    return Object.keys(clean).length ? encryptSecret(JSON.stringify(clean), this.key) : null;
  }

  /**
   * Which app every connector belongs to. Several accounts at one service are several connectors
   * on the same server address: the app is the oldest of them (createdAt, then id). A connector
   * without an address (a command) or without a sibling is its own app.
   */
  private async appIds(): Promise<Map<string, string>> {
    const rows = await this.app.db
      .select({ id: connectors.id, kind: connectors.kind, url: connectors.url })
      .from(connectors)
      .orderBy(connectors.createdAt, connectors.id);
    const oldest = new Map<string, string>();
    const out = new Map<string, string>();
    for (const r of rows) {
      const address = r.kind === "remote" && r.url ? normalizeUrl(r.url) : "";
      if (!address) {
        out.set(r.id, r.id);
        continue;
      }
      if (!oldest.has(address)) oldest.set(address, r.id);
      out.set(r.id, oldest.get(address)!);
    }
    return out;
  }

  async listAdmin(): Promise<AdminConnector[]> {
    const rows = await this.app.db.select().from(connectors).orderBy(sql`lower(${connectors.name})`);
    const appIds = await this.appIds();
    return Promise.all(rows.map((r) => this.toAdmin(r, appIds)));
  }

  async toAdmin(row: ConnectorRow, appIds?: Map<string, string>): Promise<AdminConnector> {
    const [counts] = await this.app.db
      .select({
        tools: sql<number>`count(*) filter (where ${connectorTools.available})::int`,
        unreviewed: sql<number>`count(*) filter (where ${connectorTools.available} and not ${connectorTools.reviewed})::int`,
      })
      .from(connectorTools)
      .where(eq(connectorTools.connectorId, row.id));
    const secrets = this.secrets(row);
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      icon: { initial: row.iconInitial, color: row.iconColor },
      kind: row.kind,
      enabled: row.enabled,
      url: row.url,
      transport: row.transport,
      detectedTransport: row.detectedTransport,
      headerNames: row.headerNames,
      auth: {
        mode: row.authMode,
        headerName: row.authMode === "shared_secret" || row.authMode === "user_secret" ? (row.authHeaderName ?? "Authorization") : null,
        // The prefix actually sent: "" = none; null only for modes without a secret header.
        prefix: row.authMode === "shared_secret" || row.authMode === "user_secret" ? (row.authPrefix ?? "") : null,
        secretLabel: row.secretLabel,
        hasSharedSecret: !!secrets.sharedSecret,
        oauth:
          row.authMode === "oauth"
            ? {
                scope: row.oauth?.scope ?? null,
                clientId: row.oauth?.clientId ?? null,
                hasClientSecret: !!secrets.clientSecret,
                hasRegisteredClient: !!row.oauthState?.registered,
              }
            : null,
      },
      command:
        row.kind === "command"
          ? { command: row.command ?? "", args: row.args, envNames: row.envNames, userSecretEnv: row.userSecretEnv }
          : null,
      lastSyncAt: isoOrNull(row.lastSyncAt),
      lastSyncError: row.lastSyncError,
      toolCount: counts?.tools ?? 0,
      unreviewedCount: counts?.unreviewed ?? 0,
      appId: (appIds ?? (await this.appIds())).get(row.id) ?? row.id,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  async connection(connectorId: string, userId: string): Promise<ConnectionRow | undefined> {
    const [row] = await this.app.db
      .select()
      .from(connectorConnections)
      .where(and(eq(connectorConnections.connectorId, connectorId), eq(connectorConnections.userId, userId)));
    return row;
  }

  private async pendingSignIn(connectorId: string, userId: string): Promise<boolean> {
    const [row] = await this.app.db
      .select({ h: connectorOAuthStates.stateHash })
      .from(connectorOAuthStates)
      .where(
        and(
          eq(connectorOAuthStates.connectorId, connectorId),
          eq(connectorOAuthStates.userId, userId),
          sql`${connectorOAuthStates.expiresAt} > now()`,
        ),
      )
      .limit(1);
    return !!row;
  }

  async statusFor(row: ConnectorRow, userId: string): Promise<{ status: ConnectionStatus; message: string | null; conn?: ConnectionRow }> {
    const conn = await this.connection(row.id, userId);
    if (!row.enabled) return { status: "disabled", message: "Kopplingen är avstängd av en admin.", conn };
    // none / shared_secret: one set of credentials for everyone, connected without a click.
    // A row left from before is ignored.
    if (isSharedAuth(row.authMode)) return { status: "connected", message: null };
    if (conn?.status === "connected") return { status: "connected", message: null, conn };
    if (conn?.status === "needs_auth") return { status: "needs_auth", message: conn.statusMessage ?? NEEDS_AUTH_MESSAGE, conn };
    if (row.authMode === "oauth" && (await this.pendingSignIn(row.id, userId))) {
      return { status: "needs_auth", message: PENDING_SIGNIN_MESSAGE, conn };
    }
    return { status: "not_connected", message: null, conn };
  }

  /** The person's own view of a connector, with their own status — never anyone else's. */
  async toPersonal(row: ConnectorRow, userId: string, appIds?: Map<string, string>): Promise<Connector> {
    const st = await this.statusFor(row, userId);
    const [count] = await this.app.db
      .select({ n: sql<number>`count(*)::int` })
      .from(connectorTools)
      .where(and(eq(connectorTools.connectorId, row.id), eq(connectorTools.available, true)));
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      icon: { initial: row.iconInitial, color: row.iconColor },
      kind: row.kind,
      authMode: row.authMode,
      enabled: row.enabled,
      status: st.status,
      statusMessage: st.message,
      connectedAt: st.conn?.status === "connected" ? isoOrNull(st.conn.connectedAt) : null,
      secretLabel: row.authMode === "user_secret" ? (row.secretLabel ?? "API-nyckel") : null,
      toolCount: count?.n ?? 0,
      appId: (appIds ?? (await this.appIds())).get(row.id) ?? row.id,
      // Only the person's own row is ever read here (statusFor), and never for shared sign-ins.
      accountLabel: st.conn && !isSharedAuth(row.authMode) ? st.conn.accountLabel : null,
      host: row.kind === "remote" && row.url ? hostOf(row.url) : null,
    };
  }

  /** Deletes unfinished OAuth sign-ins older than 10 minutes (run by the periodic sweep). */
  async cleanupOAuthStates(): Promise<number> {
    const gone = await this.app.db
      .delete(connectorOAuthStates)
      .where(lt(connectorOAuthStates.expiresAt, new Date()))
      .returning({ h: connectorOAuthStates.stateHash });
    return gone.length;
  }

  async listPersonal(userId: string): Promise<Connector[]> {
    const rows = await this.app.db.select().from(connectors).orderBy(sql`lower(${connectors.name})`);
    const appIds = await this.appIds();
    return Promise.all(rows.map((r) => this.toPersonal(r, userId, appIds)));
  }

  // ---------------------------------------------------------------- admin: create / update / delete

  async create(user: UserRow, input: CreateConnectorRequest): Promise<ConnectorRow> {
    const sourceId = input.auth.oauth?.googleClientSourceId;
    if (sourceId) input = withGoogleClient(input, await this.load(sourceId), this.key);
    const slug = input.slug ?? slugFromName(input.name);
    await this.validateConfig(
      {
        kind: input.kind,
        url: input.url ?? null,
        authMode: input.auth.mode,
        command: input.command?.command ?? null,
        userSecretEnv: input.command?.userSecretEnv ?? null,
        clientId: input.auth.oauth?.clientId ?? null,
      },
      { sharedSecret: input.auth.secret, clientSecret: input.auth.oauth?.clientSecret ?? undefined },
    );
    const headers = this.checkHeaders(input.headers ?? {});
    const secrets: ConnectorSecrets = {
      headers: Object.keys(headers).length ? headers : undefined,
      sharedSecret: input.auth.mode === "shared_secret" ? input.auth.secret : undefined,
      clientSecret: input.auth.mode === "oauth" ? (input.auth.oauth?.clientSecret ?? undefined) : undefined,
      env: input.kind === "command" && input.command && Object.keys(input.command.env).length ? input.command.env : undefined,
    };
    await this.assertUnique(slug, input.name, null);
    const [row] = await this.app.db
      .insert(connectors)
      .values({
        slug,
        name: input.name,
        description: input.description ?? null,
        iconInitial: input.icon?.initial ?? (input.name.trim().charAt(0).toUpperCase() || "?"),
        iconColor: input.icon?.color ?? DEFAULT_COLOR,
        kind: input.kind,
        enabled: input.enabled ?? true,
        url: input.kind === "remote" ? (input.url ?? null) : null,
        transport: input.transport ?? "auto",
        headerNames: Object.keys(headers),
        authMode: input.auth.mode,
        authHeaderName: input.auth.headerName ?? null,
        authPrefix: resolvePrefix(input.auth.prefix, input.auth.mode, input.auth.headerName ?? null),
        secretLabel: input.auth.secretLabel ?? null,
        oauth:
          input.auth.mode === "oauth"
            ? { scope: input.auth.oauth?.scope ?? null, clientId: input.auth.oauth?.clientId ?? null }
            : null,
        command: input.kind === "command" ? (input.command?.command ?? null) : null,
        args: input.command?.args ?? [],
        envNames: Object.keys(input.command?.env ?? {}),
        userSecretEnv: input.command?.userSecretEnv ?? null,
        secretsEnc: this.encSecrets(secrets),
        createdBy: user.id,
      })
      .returning();
    await this.log({ type: "user", user }, "connector.created", row!, { kind: row!.kind, authMode: row!.authMode });
    this.app.realtime.toAll({ type: "connector.changed", connectorId: row!.id, deleted: false });
    return row!;
  }

  async update(user: UserRow, id: string, input: UpdateConnectorRequest): Promise<ConnectorRow> {
    const row = await this.load(id);
    if (input.auth?.oauth?.googleClientSourceId) throw badRequest("Välj Google-klient när du skapar kopplingen.");
    if (googleService(row.url) && input.url !== undefined && input.url !== row.url &&
        input.auth?.oauth?.clientSecret === undefined && this.secrets(row).clientSecret && (input.auth?.mode ?? row.authMode) === "oauth") {
      throw badRequest("En sparad Google-hemlighet kan inte flyttas till en annan adress. Skapa en ny koppling.");
    }
    const secrets = this.secrets(row);
    const authMode = input.auth?.mode ?? row.authMode;
    const authModeChanged = authMode !== row.authMode;
    const urlChanged = input.url !== undefined && input.url !== row.url;
    const oauthClientId =
      input.auth?.oauth?.clientId !== undefined ? input.auth.oauth.clientId : (row.oauth?.clientId ?? null);

    if (input.headers !== undefined) {
      const headers = this.checkHeaders(input.headers);
      secrets.headers = Object.keys(headers).length ? headers : undefined;
    }
    if (input.auth?.secret !== undefined) secrets.sharedSecret = input.auth.secret;
    if (authMode !== "shared_secret") secrets.sharedSecret = undefined;
    if (input.auth?.oauth?.clientSecret !== undefined) secrets.clientSecret = input.auth.oauth.clientSecret ?? undefined;
    if (authMode !== "oauth") secrets.clientSecret = undefined;
    if (input.command?.env !== undefined) secrets.env = Object.keys(input.command.env).length ? input.command.env : undefined;

    await this.validateConfig(
      {
        kind: row.kind,
        url: input.url ?? row.url,
        authMode,
        command: input.command?.command ?? row.command,
        userSecretEnv: input.command?.userSecretEnv !== undefined ? input.command.userSecretEnv : row.userSecretEnv,
        clientId: oauthClientId,
      },
      { sharedSecret: secrets.sharedSecret, clientSecret: secrets.clientSecret },
    );
    if (input.name && input.name !== row.name) await this.assertUnique(null, input.name, row.id);

    const connectionAffecting =
      urlChanged ||
      authModeChanged ||
      input.transport !== undefined ||
      input.headers !== undefined ||
      input.auth !== undefined ||
      input.command !== undefined ||
      input.enabled !== undefined;
    const oauthState =
      urlChanged || authModeChanged || (input.auth?.oauth?.clientId !== undefined && oauthClientId !== row.oauth?.clientId)
        ? {}
        : row.oauthState;

    const [updated] = await this.app.db
      .update(connectors)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.icon !== undefined ? { iconInitial: input.icon.initial, iconColor: input.icon.color } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.url !== undefined && row.kind === "remote" ? { url: input.url } : {}),
        ...(input.transport !== undefined ? { transport: input.transport, detectedTransport: null } : {}),
        ...(urlChanged ? { detectedTransport: null } : {}),
        ...(input.headers !== undefined ? { headerNames: Object.keys(secrets.headers ?? {}) } : {}),
        authMode,
        ...(input.auth?.headerName !== undefined ? { authHeaderName: input.auth.headerName } : {}),
        // Omitted keeps the stored prefix (unless the mode or header changes); null = default; "" = none.
        ...(input.auth?.prefix !== undefined ||
        authModeChanged ||
        (input.auth?.headerName !== undefined && input.auth.headerName !== row.authHeaderName)
          ? {
              authPrefix: resolvePrefix(
                input.auth?.prefix,
                authMode,
                input.auth?.headerName !== undefined ? input.auth.headerName : row.authHeaderName,
              ),
            }
          : {}),
        ...(input.auth?.secretLabel !== undefined ? { secretLabel: input.auth.secretLabel } : {}),
        oauth:
          authMode === "oauth"
            ? {
                scope: input.auth?.oauth?.scope !== undefined ? input.auth.oauth.scope : (row.oauth?.scope ?? null),
                clientId: oauthClientId,
              }
            : null,
        oauthState,
        ...(input.command?.command !== undefined ? { command: input.command.command } : {}),
        ...(input.command?.args !== undefined ? { args: input.command.args } : {}),
        ...(input.command?.env !== undefined ? { envNames: Object.keys(input.command.env) } : {}),
        ...(input.command?.userSecretEnv !== undefined ? { userSecretEnv: input.command.userSecretEnv } : {}),
        secretsEnc: this.encSecrets(secrets),
        ...(connectionAffecting ? { configVersion: row.configVersion + 1 } : {}),
        updatedAt: new Date(),
      })
      .where(eq(connectors.id, id))
      .returning();

    if (connectionAffecting) await this.pool.close({ connectorId: id });
    // Credentials made for another way of signing in (or another server) mean nothing now.
    if (authModeChanged || urlChanged) {
      const dropped = await this.app.db.delete(connectorConnections).where(eq(connectorConnections.connectorId, id)).returning();
      await this.app.db.delete(connectorOAuthStates).where(eq(connectorOAuthStates.connectorId, id));
      for (const c of dropped) this.publishConnection(updated!, c.userId, "not_connected", null);
    }
    await this.log({ type: "user", user }, "connector.updated", updated!, {
      fields: Object.keys(input),
      connectionsReset: authModeChanged || urlChanged,
    });
    this.app.realtime.toAll({ type: "connector.changed", connectorId: id, deleted: false });
    if (input.enabled !== undefined) await this.publishBotsUsing(id);
    return updated!;
  }

  async remove(user: UserRow, id: string): Promise<void> {
    const row = await this.load(id);
    const affectedBots = await this.botsUsing(id);
    await this.pool.close({ connectorId: id });
    const tools = await this.app.db.select({ m: connectorTools.modelName }).from(connectorTools).where(eq(connectorTools.connectorId, id));
    await this.app.db.transaction(async (tx) => {
      if (tools.length) await tx.delete(toolRules).where(inArray(toolRules.tool, tools.map((t) => t.m)));
      await tx.delete(connectors).where(eq(connectors.id, id)); // cascades tools, connections, states, bot access
      await this.log({ type: "user", user }, "connector.deleted", row, { name: row.name }, tx);
    });
    this.app.realtime.toAll({ type: "connector.changed", connectorId: id, deleted: true });
    for (const b of affectedBots) await publishBot(this.app, b);
  }

  /**
   * One more account slot of the same app: a new connector with the same configuration under its
   * own name. Stored secrets and the OAuth client are copied as they are (still encrypted, never
   * read here), and so are the tools with their review, so nothing has to be reviewed twice.
   * Nobody is connected to the copy and no bot has access to it.
   */
  async duplicate(user: UserRow, id: string, name: string): Promise<ConnectorRow> {
    const src = await this.load(id);
    await this.assertUnique(null, name, null);
    const slug = await this.freeSlug(slugFromName(name));
    const copy = await this.app.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(connectors)
        .values({
          slug,
          name,
          description: src.description,
          iconInitial: src.iconInitial,
          iconColor: src.iconColor,
          kind: src.kind,
          enabled: src.enabled,
          url: src.url,
          transport: src.transport,
          detectedTransport: src.detectedTransport,
          headerNames: src.headerNames,
          authMode: src.authMode,
          authHeaderName: src.authHeaderName,
          authPrefix: src.authPrefix,
          secretLabel: src.secretLabel,
          oauth: src.oauth,
          oauthState: src.oauthState,
          command: src.command,
          args: src.args,
          envNames: src.envNames,
          userSecretEnv: src.userSecretEnv,
          secretsEnc: src.secretsEnc,
          // The tools come along, so the first connection need not list them again.
          lastSyncAt: src.lastSyncAt,
          lastSyncError: src.lastSyncError,
          createdBy: user.id,
        })
        .returning();
      const tools = await tx.select().from(connectorTools).where(eq(connectorTools.connectorId, src.id));
      const taken = new Set((await tx.select({ m: connectorTools.modelName }).from(connectorTools)).map((r) => r.m));
      for (const t of tools) {
        // Model-facing names carry the slug, so the copy gets its own.
        const modelName = modelToolName(slug, t.name, taken);
        taken.add(modelName);
        await tx.insert(connectorTools).values({
          connectorId: row!.id,
          name: t.name,
          modelName,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations,
          contentHash: t.contentHash,
          suggestedClass: t.suggestedClass,
          suggestedCategories: t.suggestedCategories,
          toolClass: t.toolClass,
          categories: t.categories,
          reviewed: t.reviewed,
          reviewedBy: t.reviewedBy,
          reviewedAt: t.reviewedAt,
          reviewedHash: t.reviewedHash,
          reviewedDescription: t.reviewedDescription,
          available: t.available,
        });
      }
      // What "new mail" and "new file" mean for the app is admin configuration too.
      const sources = await tx.select().from(connectorTriggerSources).where(eq(connectorTriggerSources.connectorId, src.id));
      for (const s of sources) {
        await tx.insert(connectorTriggerSources).values({
          connectorId: row!.id,
          kind: s.kind,
          tool: s.tool,
          arguments: s.arguments,
          paths: s.paths,
          preset: s.preset,
          updatedBy: s.updatedBy,
        });
      }
      await this.log({ type: "user", user }, "connector.created", row!, { kind: row!.kind, authMode: row!.authMode, copyOf: src.slug }, tx);
      return row!;
    });
    this.app.realtime.toAll({ type: "connector.changed", connectorId: copy.id, deleted: false });
    return copy;
  }

  /** `base` when no connector uses it, otherwise with the first free number at the end (within 16 characters). */
  private async freeSlug(base: string): Promise<string> {
    const taken = new Set((await this.app.db.select({ s: connectors.slug }).from(connectors)).map((r) => r.s));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) {
      const slug = `${base.slice(0, 16 - String(i).length)}${i}`;
      if (!taken.has(slug)) return slug;
    }
  }

  private async validateConfig(
    c: { kind: string; url: string | null; authMode: string; command: string | null; userSecretEnv: string | null; clientId: string | null },
    s: { sharedSecret?: string; clientSecret?: string },
  ): Promise<true> {
    if (c.kind === "remote") {
      if (!c.url) throw badRequest("En fjärrkoppling behöver en adress (url).");
      try {
        await checkConnectorUrl(c.url, this.net);
      } catch (err) {
        if (err instanceof ConnectorNetError) throw badRequest(err.message);
        throw err;
      }
    } else {
      if (!this.app.config.connectors.commandsEnabled) {
        throw new AppError(
          403,
          "forbidden",
          "Kommandokopplingar startar program på hubbens dator och är avstängda. Sätt CONNECTOR_COMMANDS_ENABLED=true för att tillåta dem.",
        );
      }
      if (!c.command) throw badRequest("En kommandokoppling behöver ett kommando.");
      if (c.authMode !== "none" && c.authMode !== "user_secret") {
        throw badRequest("En kommandokoppling kan bara använda ingen inloggning eller en personlig nyckel.");
      }
      if (c.authMode === "user_secret" && !c.userSecretEnv) {
        throw badRequest("Ange vilken miljövariabel varje persons nyckel ska läggas i (userSecretEnv).");
      }
    }
    if (c.authMode === "shared_secret" && !s.sharedSecret) throw badRequest("Ange den delade nyckeln (auth.secret).");
    if (c.authMode === "oauth" && googleService(c.url) && (!c.clientId || !s.clientSecret?.trim())) {
      throw badRequest("Välj Google Workspace under Appar eller ange både klient-id och klienthemlighet från Google Cloud.");
    }
    if (c.authMode === "oauth" && s.clientSecret && !c.clientId) throw badRequest("En klienthemlighet kräver ett klient-id.");
    return true;
  }

  private checkHeaders(headers: Record<string, string>): Record<string, string> {
    for (const name of Object.keys(headers)) {
      if (RESERVED_HEADERS.test(name)) throw badRequest(`Headern ${name} sätts av hubben och kan inte anges.`);
    }
    return headers;
  }

  private async assertUnique(slug: string | null, name: string, exceptId: string | null): Promise<void> {
    const rows = await this.app.db
      .select({ id: connectors.id, slug: connectors.slug, name: connectors.name })
      .from(connectors)
      .where(
        and(
          slug ? sql`(${connectors.slug} = ${slug} or lower(${connectors.name}) = lower(${name}))` : sql`lower(${connectors.name}) = lower(${name})`,
          exceptId ? ne(connectors.id, exceptId) : undefined,
        ),
      );
    if (rows.some((r) => r.slug === slug)) throw conflict(`Kortnamnet ${slug} används redan av en annan koppling.`);
    if (rows.length) throw conflict(`Det finns redan en koppling som heter ${name}.`);
  }

  // ---------------------------------------------------------------- each person's connection

  /**
   * Connects the person's account. oauth: returns the authorization URL (the connection
   * is made in the callback). user_secret: stores the key after the server accepted it.
   */
  async connect(user: UserRow, connectorId: string, secret: string | undefined, sessionToken: string): Promise<string | null> {
    const row = await this.load(connectorId);
    if (!row.enabled) throw badRequest(`Kopplingen ${row.name} är avstängd.`);

    if (row.authMode === "oauth") return this.startOAuth(user, row, sessionToken);
    // Shared credentials: everyone is already connected. Nothing to store; answer as connected.
    if (isSharedAuth(row.authMode)) {
      if (!row.lastSyncAt) void this.sync(row.id, user.id, { type: "user", user }).catch(() => undefined);
      return null;
    }

    if (row.authMode === "user_secret") {
      if (!secret) throw badRequest(`Ange din ${(row.secretLabel ?? "API-nyckel").toLowerCase()} för ${row.name}.`);
      await this.saveConnection(row, user.id, { secretEnc: encryptSecret(secret, this.key) });
      await this.pool.close({ connectorId: row.id, userId: user.id });
      try {
        const tools = await this.pool.listTools(row.id, user.id);
        if (!row.lastSyncAt) await this.applyToolList(row, tools, { type: "user", user }).catch(() => undefined);
      } catch (err) {
        if (err instanceof NeedsAuthError) {
          await this.app.db
            .delete(connectorConnections)
            .where(and(eq(connectorConnections.connectorId, row.id), eq(connectorConnections.userId, user.id)));
          this.publishConnection(row, user.id, "not_connected", null);
          throw badRequest(`${row.name} godtog inte nyckeln. Kontrollera den och försök igen.`);
        }
        // Unreachable right now: keep the key, it is tried again at the next use.
      }
    } else {
      await this.saveConnection(row, user.id, {});
      if (!row.lastSyncAt) void this.sync(row.id, user.id, { type: "user", user }).catch(() => undefined);
    }
    await this.connected(row, user);
    return null;
  }

  /**
   * A person who connects an app means to use it: it is turned on (Läs och skriv) for their bots. A choice
   * already stored for a bot, "Av" included, is never changed. Nothing is loosened by this: a tool no admin
   * has reviewed still asks on a card before every call, and a reviewed one follows its class and categories.
   */
  private async turnOn(rows: Pick<ConnectorRow, "id" | "kind" | "authMode" | "url">[], botIds: string[]): Promise<void> {
    // CONNECTOR_AUTO_ACCESS=false: access is given per bot only.
    if (!this.app.config.connectors.autoAccess || !botIds.length) return;
    const connectorIds = rows.filter(autoAccessEligible).map((r) => r.id);
    if (!connectorIds.length) return;
    await this.app.db
      .insert(botConnectors)
      .values(connectorIds.flatMap((connectorId) => botIds.map((botId) => ({ botId, connectorId, access: "read_write" as const }))))
      .onConflictDoNothing();
  }

  /** A new bot gets the apps its owner has connected, as the owner's other bots did when they were connected. */
  async turnOnConnectedFor(bot: { id: string; ownerId: string }): Promise<void> {
    const rows = await this.app.db
      .select({ id: connectors.id, kind: connectors.kind, authMode: connectors.authMode, url: connectors.url })
      .from(connectorConnections)
      .innerJoin(connectors, eq(connectors.id, connectorConnections.connectorId))
      .where(and(eq(connectorConnections.userId, bot.ownerId), eq(connectorConnections.status, "connected")));
    await this.turnOn(rows, [bot.id]);
  }

  private async saveConnection(row: ConnectorRow, userId: string, patch: Partial<typeof connectorConnections.$inferInsert>) {
    const now = new Date();
    await this.app.db
      .insert(connectorConnections)
      .values({ connectorId: row.id, userId, status: "connected", statusMessage: null, connectedAt: now, ...patch })
      .onConflictDoUpdate({
        target: [connectorConnections.connectorId, connectorConnections.userId],
        set: { status: "connected", statusMessage: null, connectedAt: now, updatedAt: now, ...patch },
      });
  }

  private async connected(row: ConnectorRow, user: UserRow): Promise<void> {
    await this.log({ type: "user", user }, "connection.connected", row, { userId: user.id }, undefined, user.id);
    const owned = await this.app.db
      .select({ id: bots.id })
      .from(bots)
      .where(and(eq(bots.ownerId, user.id), eq(bots.archived, false)));
    await this.turnOn(
      [row],
      owned.map((b) => b.id),
    );
    this.publishConnection(row, user.id, "connected", null);
    await this.publishBotsOf(row.id, user.id);
  }

  async disconnect(user: UserRow, connectorId: string): Promise<void> {
    const row = await this.load(connectorId);
    if (isSharedAuth(row.authMode)) {
      throw badRequest(`${row.name} använder en gemensam inloggning för alla och kan inte kopplas från. Stäng av botarnas åtkomst i stället.`);
    }
    const conn = await this.connection(row.id, user.id);
    await this.pool.close({ connectorId: row.id, userId: user.id });
    if (conn && row.authMode === "oauth" && (conn.refreshTokenEnc || conn.accessTokenEnc) &&
        !(await otherGoogleConnection(this.app.db, row, user.id))) {
      try {
        const o = await this.oauthFor(row);
        if (conn.refreshTokenEnc) await revokeToken(o, decryptSecret(conn.refreshTokenEnc, this.key), "refresh_token");
        if (conn.accessTokenEnc) await revokeToken(o, decryptSecret(conn.accessTokenEnc, this.key), "access_token");
      } catch {
        // Local deletion is what matters.
      }
    }
    await this.app.db
      .delete(connectorConnections)
      .where(and(eq(connectorConnections.connectorId, row.id), eq(connectorConnections.userId, user.id)));
    await this.app.db
      .delete(connectorOAuthStates)
      .where(and(eq(connectorOAuthStates.connectorId, row.id), eq(connectorOAuthStates.userId, user.id)));
    if (conn) await this.log({ type: "user", user }, "connection.disconnected", row, { userId: user.id }, undefined, user.id);
    this.publishConnection(row, user.id, row.enabled ? "not_connected" : "disabled", null);
    await this.publishBotsOf(row.id, user.id);
  }

  /**
   * The person's own name for the account they connected (e.g. "Jobbet"); null or "" clears it.
   * The hub cannot ask the service which account it is, so the person says it themselves.
   * It lives on their connection row: nobody else sees it, and it goes when they disconnect.
   */
  async setAccountLabel(user: UserRow, connectorId: string, label: string | null): Promise<void> {
    const row = await this.load(connectorId);
    const none = conflict(`Du har inget eget konto kopplat hos ${row.name}.`);
    // A shared sign-in has no account of the person's own (a row left from before is ignored).
    if (isSharedAuth(row.authMode)) throw none;
    const updated = await this.app.db
      .update(connectorConnections)
      .set({ accountLabel: label || null })
      .where(and(eq(connectorConnections.connectorId, row.id), eq(connectorConnections.userId, user.id)))
      .returning({ userId: connectorConnections.userId });
    if (!updated.length) throw none;
    // The person's other tabs fetch the connector again.
    const st = await this.statusFor(row, user.id);
    this.publishConnection(row, user.id, st.status, st.message);
  }

  /** Marks the person's connection as needing a new sign-in; logs and tells them live. */
  async markNeedsAuth(row: ConnectorRow, userId: string, message: string): Promise<void> {
    const [updated] = await this.app.db
      .update(connectorConnections)
      .set({ status: "needs_auth", statusMessage: message, updatedAt: new Date() })
      .where(
        and(
          eq(connectorConnections.connectorId, row.id),
          eq(connectorConnections.userId, userId),
          eq(connectorConnections.status, "connected"),
        ),
      )
      .returning();
    // The session itself is dropped by the pool when the NeedsAuthError reaches it.
    if (!updated) return; // already needs_auth (or gone)
    await this.log({ type: "system" }, "connection.needs_auth", row, { userId }, undefined, userId);
    this.publishConnection(row, userId, "needs_auth", message);
    await this.publishBotsOf(row.id, userId);
    await this.notifyNeedsAuth(userId, null, row.name, row.id);
  }

  /** N-01: a connection that needs a new sign-in notifies its person. */
  private async notifyNeedsAuth(userId: string, botId: string | null, name: string, connectorId: string): Promise<void> {
    await this.app.notifications
      .notify({
        userId,
        kind: "connector_auth",
        botId,
        title: `${name} behöver loggas in igen`,
        body: `Kopplingen till ${name} måste loggas in på nytt under Appar innan botarna kan använda den.`,
        link: { type: "connector", id: connectorId },
      })
      .catch((err) => console.error("notify connector_auth failed", err));
  }

  private publishConnection(row: ConnectorRow, userId: string, status: ConnectionStatus, statusMessage: string | null) {
    this.app.realtime.toUser(userId, { type: "connection.updated", connectorId: row.id, status, statusMessage });
  }

  // ---------------------------------------------------------------- OAuth

  private async oauthFor(row: ConnectorRow, fresh = false) {
    const client = googleClient(row, this.key);
    if (client) return googleOAuth(client, this.net);
    const o = await resolveOAuth(row, {
      key: this.key,
      redirectUri: this.app.config.connectors.oauthRedirectUri,
      clientSecret: this.secrets(row).clientSecret ?? null,
      net: this.net,
      fresh,
    });
    if (o.changed) {
      await this.app.db.update(connectors).set({ oauthState: o.state }).where(eq(connectors.id, row.id));
      row.oauthState = o.state;
    }
    return o;
  }

  async googleWorkspace(user: UserRow): Promise<GoogleWorkspaceStatus> {
    return (await workspaceCatalog(this.app.db, user.id, this.key, this.app.config.connectors.oauthRedirectUri)).status;
  }

  async startWorkspace(user: UserRow, input: GoogleWorkspaceConnect, sessionToken: string): Promise<string> {
    const redirectUri = this.app.config.connectors.oauthRedirectUri;
    const state = randomToken(32);
    const result = await this.app.db.transaction(async (tx) => {
      const { targets, created, client } = await prepareWorkspace(tx, user, input, this.key, redirectUri);
      for (const row of created) {
        await this.log({ type: "user", user }, "connector.created", row, { kind: row.kind, authMode: row.authMode }, tx);
      }
      const { authorizationUrl, codeVerifier } = await buildAuthorizationUrl(googleOAuth(client, this.net), {
        redirectUri, scope: scopeFor(targets), state,
      });
      // One PKCE challenge for the whole selection. Each app has its own pending
      // marker so disconnecting or restarting any of them invalidates the batch.
      const ids = targets.map((r) => r.id);
      const proof = encryptSecret("workspace:" + JSON.stringify({
        codeVerifier, targets: targets.map((r) => ({ id: r.id, version: r.configVersion })),
      }), this.key);
      await tx.delete(connectorOAuthStates).where(and(eq(connectorOAuthStates.userId, user.id),
        inArray(connectorOAuthStates.connectorId, ids)));
      await tx.insert(connectorOAuthStates).values(ids.map((id, i) => ({
        stateHash: sha256(i === 0 ? state : randomToken(32)), connectorId: id,
        userId: user.id, sessionHash: sha256(sessionToken), codeVerifierEnc: proof,
        redirectUri, expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
      })));
      return { created, authorizationUrl };
    });
    for (const row of result.created) {
      this.app.realtime.toAll({ type: "connector.changed", connectorId: row.id, deleted: false });
    }
    return result.authorizationUrl.toString();
  }

  private async startOAuth(user: UserRow, row: ConnectorRow, sessionToken: string): Promise<string> {
    const redirectUri = this.app.config.connectors.oauthRedirectUri;
    let o;
    try {
      o = await this.oauthFor(row, true);
    } catch (err) {
      if (err instanceof OAuthSetupError) throw badRequest(err.message);
      throw err;
    }
    const state = randomToken(32);
    const { authorizationUrl, codeVerifier } = await buildAuthorizationUrl(o, {
      redirectUri,
      scope: row.oauth?.scope ?? null,
      state,
    });
    await this.app.db
      .delete(connectorOAuthStates)
      .where(and(eq(connectorOAuthStates.connectorId, row.id), eq(connectorOAuthStates.userId, user.id)));
    await this.app.db.insert(connectorOAuthStates).values({
      stateHash: sha256(state),
      connectorId: row.id,
      userId: user.id,
      sessionHash: sha256(sessionToken),
      codeVerifierEnc: encryptSecret(codeVerifier, this.key),
      redirectUri,
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
    });
    const current = await this.connection(row.id, user.id);
    if (!current) this.publishConnection(row, user.id, "needs_auth", PENDING_SIGNIN_MESSAGE);
    return authorizationUrl.toString();
  }

  /**
   * The provider's redirect. The state is single use: it is deleted whatever happens, and it
   * only counts for the person and browser session that started the sign-in.
   */
  async finishOAuth(
    q: { state?: string; code?: string; error?: string },
    user: UserRow | null,
    sessionToken: string | undefined,
  ): Promise<{ connectorId: string | null; ok: boolean; reason: string | null; workspace?: boolean }> {
    if (!q.state) return { connectorId: null, ok: false, reason: "missing_state" };
    const [st] = await this.app.db
      .delete(connectorOAuthStates)
      .where(eq(connectorOAuthStates.stateHash, sha256(q.state)))
      .returning();
    if (!st) return { connectorId: null, ok: false, reason: "invalid_state" };
    if (st.expiresAt.getTime() < Date.now()) return { connectorId: st.connectorId, ok: false, reason: "expired" };
    if (!user || !sessionToken || user.id !== st.userId || sha256(sessionToken) !== st.sessionHash) {
      return { connectorId: st.connectorId, ok: false, reason: "wrong_session" };
    }
    const verifier = decryptSecret(st.codeVerifierEnc, this.key);
    if (verifier.startsWith("workspace:")) {
      return this.finishWorkspace(user, st, verifier.slice("workspace:".length), q);
    }
    const row = await this.load(st.connectorId);
    if (q.error || !q.code) {
      this.publishConnection(row, user.id, (await this.statusFor(row, user.id)).status, null);
      return { connectorId: row.id, ok: false, reason: q.error === "access_denied" ? "denied" : "provider_error" };
    }
    let tokens;
    try {
      const o = await this.oauthFor(row);
      tokens = await exchangeCode(o, {
        code: q.code,
        codeVerifier: verifier,
        redirectUri: st.redirectUri,
      });
    } catch (err) {
      console.error(`OAuth code exchange failed for connector ${row.id}: ${describeError(err)}`);
      return { connectorId: row.id, ok: false, reason: err instanceof OAuthClientRejectedError ? "client_rejected" : "exchange_failed" };
    }
    await this.saveConnection(row, user.id, this.tokenColumns(tokens, null));
    await this.pool.close({ connectorId: row.id, userId: user.id });
    await this.connected(row, user);
    if (!row.lastSyncAt) void this.sync(row.id, user.id, { type: "user", user }).catch(() => undefined);
    return { connectorId: row.id, ok: true, reason: null };
  }

  private async finishWorkspace(
    user: UserRow,
    state: typeof connectorOAuthStates.$inferSelect,
    proof: string,
    q: { code?: string; error?: string },
  ) {
    const result = (reason: string | null) => ({ connectorId: state.connectorId, workspace: true, ok: !reason, reason });
    const { targets, codeVerifier } = JSON.parse(proof) as {
      targets: { id: string; version: number }[]; codeVerifier: string;
    };
    const ids = targets.map((t) => t.id);
    const rest = await this.app.db.delete(connectorOAuthStates).where(and(
      eq(connectorOAuthStates.userId, user.id), eq(connectorOAuthStates.codeVerifierEnc, state.codeVerifierEnc),
    )).returning({ id: connectorOAuthStates.connectorId });
    if (q.error || !q.code) return result(q.error === "access_denied" ? "denied" : "google_setup");
    if (ids[0] !== state.connectorId || rest.length !== ids.length - 1) return result("workspace_changed");
    const rows = await this.app.db.select().from(connectors).where(inArray(connectors.id, ids));
    const unchanged = (items: ConnectorRow[]) => items.length === targets.length &&
      items.every((r) => r.enabled && targets.some((t) => t.id === r.id && t.version === r.configVersion));
    if (!unchanged(rows)) return result("workspace_changed");
    const client = googleClient(rows[0]!, this.key);
    if (!client || !validSelection(rows, client, this.key)) return result("workspace_changed");
    let tokens;
    try {
      tokens = await exchangeCode(googleOAuth(client, this.net), {
        code: q.code, codeVerifier, redirectUri: state.redirectUri,
      });
    } catch {
      return result("google_setup");
    }
    // Google's granular consent can return only some requested permissions.
    // Do not report a service as connected without evidence of every requested scope.
    const granted = new Set(tokens.scope?.split(/\s+/));
    if (scopeFor(rows).split(" ").some((s) => !granted.has(s))) return result("incomplete_scopes");
    if (!tokens.refresh_token) return result("google_setup");
    try {
      await this.app.db.transaction(async (tx) => {
        const current = await tx.select().from(connectors).where(inArray(connectors.id, ids)).for("update");
        if (!unchanged(current)) throw conflict("Google-inställningarna ändrades.");
        // A parallel sign-in must never replace a previously connected account.
        const inserted = await tx.insert(connectorConnections).values(rows.map((row) => ({
          connectorId: row.id, userId: user.id, status: "connected" as const, connectedAt: new Date(),
          ...this.tokenColumns(tokens, null),
        }))).onConflictDoNothing().returning({ id: connectorConnections.connectorId });
        if (inserted.length !== rows.length) throw conflict("Kontot har redan anslutits.");
      });
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 409) return result("workspace_changed");
      throw err;
    }
    for (const row of rows) {
      await this.connected(row, user);
      if (!row.lastSyncAt) void this.sync(row.id, user.id, { type: "user", user }).catch(() => undefined);
    }
    return result(null);
  }

  private tokenColumns(
    tokens: { access_token: string; refresh_token?: string; expires_in?: number; token_type?: string; scope?: string },
    previousRefreshEnc: string | null,
  ) {
    return {
      accessTokenEnc: encryptSecret(tokens.access_token, this.key),
      // Servers may rotate refresh tokens or keep the old one.
      refreshTokenEnc: tokens.refresh_token ? encryptSecret(tokens.refresh_token, this.key) : previousRefreshEnc,
      tokenType: tokens.token_type ?? "Bearer",
      scope: tokens.scope ?? null,
      expiresAt: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null,
    };
  }

  /**
   * Refreshes the person's access token (one refresh at a time per connection). A refresh the provider
   * rejects marks the connection needs_auth — by every caller that is not a warm-up (passive).
   */
  private async refresh(row: ConnectorRow, userId: string, opts: CredentialOpts = {}): Promise<void> {
    const k = `${row.id}:${userId}`;
    let p = this.refreshing.get(k);
    if (!p) {
      p = this.refreshOnce(row, userId).finally(() => this.refreshing.delete(k));
      this.refreshing.set(k, p);
    }
    try {
      await p;
    } catch (err) {
      if (err instanceof RefreshRejected) {
        if (!opts.passive) await this.markNeedsAuth(row, userId, NEEDS_AUTH_MESSAGE);
        throw new NeedsAuthError(row.id, userId, NEEDS_AUTH_MESSAGE);
      }
      throw err;
    }
  }

  private async refreshOnce(row: ConnectorRow, userId: string): Promise<void> {
    const conn = await this.connection(row.id, userId);
    if (!conn || conn.status !== "connected") throw new NeedsAuthError(row.id, userId, NEEDS_AUTH_MESSAGE);
    if (!conn.refreshTokenEnc) throw new RefreshRejected();
    let tokens;
    try {
      const o = await this.oauthFor(row);
      tokens = await refreshTokens(o, decryptSecret(conn.refreshTokenEnc, this.key));
    } catch (err) {
      // Only a provider saying the refresh token or client is no longer good forces a new sign-in;
      // outages, rate limits, timeouts and DNS failures leave the connection for the next call.
      if (isRefreshRejected(err)) throw new RefreshRejected();
      throw new ConnectorUnavailableError(`Kunde inte förnya inloggningen hos ${row.name}: ${describeError(err)}`);
    }
    await this.app.db
      .update(connectorConnections)
      .set({ ...this.tokenColumns(tokens, conn.refreshTokenEnc), updatedAt: new Date() })
      .where(and(eq(connectorConnections.connectorId, row.id), eq(connectorConnections.userId, userId)));
  }

  // ---------------------------------------------------------------- credentials for the pool

  async credentials(
    row: ConnectorRow,
    userId: string,
    opts: CredentialOpts = {},
  ): Promise<{ headers: Record<string, string>; env: Record<string, string> }> {
    const secrets = this.secrets(row);
    const headers: Record<string, string> = { ...(secrets.headers ?? {}) };
    const env: Record<string, string> = { ...(secrets.env ?? {}) };
    const authHeader = row.authHeaderName ?? "Authorization";
    const withPrefix = (v: string) => (row.authPrefix ? `${row.authPrefix} ${v}` : v);

    switch (row.authMode) {
      case "none":
        break;
      case "shared_secret":
        if (secrets.sharedSecret) headers[authHeader] = withPrefix(secrets.sharedSecret);
        break;
      case "user_secret": {
        const conn = await this.connection(row.id, userId);
        if (!conn?.secretEnc) throw new ConnectorUnavailableError(`Kontot hos ${row.name} är inte kopplat.`, "connector_not_connected");
        if (conn.status !== "connected") throw new NeedsAuthError(row.id, userId, conn.statusMessage ?? NEEDS_AUTH_MESSAGE);
        const secret = decryptSecret(conn.secretEnc, this.key);
        if (row.kind === "command") env[row.userSecretEnv!] = secret;
        else headers[authHeader] = withPrefix(secret);
        break;
      }
      case "oauth": {
        let conn = await this.connection(row.id, userId);
        if (!conn?.accessTokenEnc) throw new ConnectorUnavailableError(`Kontot hos ${row.name} är inte kopplat.`, "connector_not_connected");
        if (conn.status !== "connected") throw new NeedsAuthError(row.id, userId, conn.statusMessage ?? NEEDS_AUTH_MESSAGE);
        if (conn.expiresAt && conn.expiresAt.getTime() - REFRESH_MARGIN_MS < Date.now()) {
          await this.refresh(row, userId, opts);
          conn = (await this.connection(row.id, userId))!;
        }
        headers.Authorization = `Bearer ${decryptSecret(conn.accessTokenEnc!, this.key)}`;
        break;
      }
    }
    return { headers, env };
  }

  async onUnauthorized(row: ConnectorRow, userId: string, alreadyRetried: boolean, opts: CredentialOpts = {}): Promise<void> {
    if (row.authMode === "shared_secret") {
      throw new ConnectorUnavailableError(`${row.name} godtog inte den delade nyckeln. Be en admin kontrollera kopplingen.`);
    }
    if (row.authMode === "none") {
      throw new ConnectorUnavailableError(`${row.name} kräver inloggning, men kopplingen är inställd utan. Be en admin kontrollera kopplingen.`);
    }
    if (row.authMode === "oauth" && !alreadyRetried) {
      await this.refresh(row, userId, opts); // throws NeedsAuthError when it cannot
      return;
    }
    const message =
      row.authMode === "user_secret" ? "Nyckeln godtas inte längre. Ange en ny nyckel." : NEEDS_AUTH_MESSAGE;
    // A warm-up leaves the status alone: the next real call finds the same and records it.
    if (!opts.passive) await this.markNeedsAuth(row, userId, message);
    throw new NeedsAuthError(row.id, userId, message);
  }

  // ---------------------------------------------------------------- tool sync and review

  startDiscovery(): void {
    if (this.discoveryTimer || this.app.config.schedulerIntervalMs <= 0) return;
    this.discoveryStopped = false;
    this.discoveryTimer = setInterval(() => { void this.discoverLeifTools(); }, 15 * 60_000);
    this.discoveryTimer.unref();
    void this.discoverLeifTools();
  }

  async stopDiscovery(): Promise<void> {
    this.discoveryStopped = true;
    clearInterval(this.discoveryTimer);
    this.discoveryTimer = undefined;
    if (this.discovery) await within(this.discovery, 2000);
  }

  private leifTarget(db: DbOrTx) {
    return db.select({
      row: connectors, owner: users.id,
      // PostgreSQL row versions detect a new sync, reconfiguration, key
      // rotation or admin change, even within the same JS millisecond.
      revision: sql<string>`concat_ws('/', ${connectors.id}, ${connectors}.xmin, ${connectorConnections}.xmin, ${users}.xmin)`,
    }).from(connectors)
      .innerJoin(users, eq(users.id, connectors.createdBy))
      .innerJoin(connectorConnections, and(eq(connectorConnections.connectorId, connectors.id),
        eq(connectorConnections.userId, users.id)))
      .where(and(eq(connectors.slug, "leif"), eq(connectors.url, "https://leif.srv1589190.hstgr.cloud/mcp"),
        eq(connectors.kind, "remote"), eq(connectors.authMode, "user_secret"), eq(connectors.enabled, true),
        isNotNull(connectors.lastSyncAt), eq(users.role, "admin"), isNull(users.deactivatedAt),
        eq(connectorConnections.status, "connected"), ne(connectorConnections.secretEnc, "")));
  }

  discoverLeifTools(): Promise<void> {
    if (this.discoveryStopped) return Promise.resolve();
    return this.discovery ??= this.pollLeif().catch(() => {
      // Transport failures may include private server data. Keep the last
      // successful catalog and the owner's sign-in intact until the next tick.
      console.warn("Leifs verktygslista kunde inte kontrolleras. Nytt försök vid nästa kontroll.");
    }).finally(() => { this.discovery = undefined; });
  }

  private async pollLeif(): Promise<void> {
    const [target] = await this.leifTarget(this.app.db);
    if (!target || this.discoveryStopped) return;
    const tools = await this.discoveryRevision.run(target.revision, () =>
      this.pool.listTools(target.row.id, target.owner, { passive: true }));
    if (this.discoveryStopped) return;
    await this.applyToolList(target.row, tools, { type: "system" }, target.revision);
  }

  /** Lists the server's tools with `viaUserId`'s credentials and stores them. */
  async sync(connectorId: string, viaUserId: string, actor: Actor) {
    const row = await this.load(connectorId);
    let tools: Tool[];
    try {
      tools = await this.pool.listTools(row.id, viaUserId);
    } catch (err) {
      const message =
        err instanceof NeedsAuthError || err instanceof ConnectorUnavailableError
          ? err.message
          : `Kunde inte hämta verktygen: ${describeError(err)}`;
      await this.app.db.update(connectors).set({ lastSyncError: message }).where(eq(connectors.id, row.id));
      await this.log(actor, "connector.sync_failed", row, { error: message.slice(0, 300) });
      this.app.realtime.toAll({ type: "connector.changed", connectorId: row.id, deleted: false });
      throw new AppError(502, "provider_error", message);
    }
    return this.applyToolList(row, tools, actor);
  }

  /** Stores a tool list (from a sync or a list_changed notification). One at a time per connector. */
  async applyToolList(row: ConnectorRow, tools: Tool[], actor: Actor, discoveryRevision?: string) {
    const prev = this.syncing.get(row.id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.applyToolListNow(row, tools, actor, discoveryRevision));
    this.syncing.set(row.id, next);
    try {
      return await next;
    } finally {
      if (this.syncing.get(row.id) === next) this.syncing.delete(row.id);
    }
  }

  private async applyToolListNow(row: ConnectorRow, tools: Tool[], actor: Actor, discoveryRevision?: string) {
    const cfg = this.app.config.connectors;
    const added: string[] = [];
    const changed: string[] = [];
    const removed: string[] = [];
    const seen = new Set<string>();

    const publish = await this.app.db.transaction(async (tx) => {
      if (discoveryRevision) {
        const [current] = await this.leifTarget(tx).for("update");
        if (this.discoveryStopped || current?.revision !== discoveryRevision) return false;
      }
      const existing = await tx.select().from(connectorTools).where(eq(connectorTools.connectorId, row.id));
      if (discoveryRevision) {
        // A shorter or malformed response must never retire reviewed tools.
        // Explicit admin sync remains available for intentional removals.
        const names = new Set(tools.map((tool) => tool.name));
        if (!tools.length || tools.length > cfg.maxTools || names.size !== tools.length ||
            tools.some((tool) => !tool.name || cleanText(tool.name, 128) !== tool.name || tool.inputSchema?.type !== "object") ||
            existing.some((tool) => tool.available && !names.has(tool.name))) {
          console.warn("Leifs verktygslista var ofullständig. Den sparade listan behålls.");
          return false;
        }
      }
      const byName = new Map(existing.map((t) => [t.name, t]));
      const taken = new Set((await tx.select({ m: connectorTools.modelName }).from(connectorTools)).map((r) => r.m));
      let titleChanged = false;

      for (const tool of tools) {
        if (seen.size >= cfg.maxTools) break;
        const name = cleanText(tool.name, 128);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const description = cleanText(tool.description ?? "", cfg.maxDescription) || "(Ingen beskrivning.)";
        const old = byName.get(name);
        const incoming = sanitizeSchema(tool.inputSchema, cfg.maxSchemaChars);
        const annotations = pickAnnotations(tool.annotations);
        const title = cleanText(tool.title ?? annotations.title ?? "", 200) || null;
        const inputSchema = name === "add_source" && old && old.available && old.reviewed &&
          old.reviewedHash === old.contentHash && row.slug === "leif" && row.kind === "remote" &&
          row.authMode === "user_secret" && row.url === "https://leif.srv1589190.hstgr.cloud/mcp" &&
          onlyLeifBeatHelpChanged(old, incoming, description, annotations)
          ? old.inputSchema : incoming;
        const hash = toolContentHash({ description, inputSchema, annotations });
        const suggestion = suggestFromAnnotations(annotations, name);
        if (!old) {
          const modelName = modelToolName(row.slug, name, taken);
          taken.add(modelName);
          await tx.insert(connectorTools).values({
            connectorId: row.id,
            name,
            modelName,
            title,
            description,
            inputSchema,
            annotations,
            contentHash: hash,
            suggestedClass: suggestion.toolClass,
            suggestedCategories: suggestion.categories,
            toolClass: suggestion.toolClass,
            categories: suggestion.categories,
          });
          added.push(name);
        } else if (old.contentHash !== hash || (discoveryRevision && !old.available)) {
          // Changed definitions and previously withdrawn tools rediscovered
          // in the background both need a fresh review.
          const keptForbidden = old.categories.filter((c) => isForbidden([c]));
          await tx
            .update(connectorTools)
            .set({
              title,
              description,
              inputSchema,
              annotations,
              contentHash: hash,
              suggestedClass: suggestion.toolClass,
              suggestedCategories: suggestion.categories,
              toolClass: suggestion.toolClass,
              categories: [...new Set([...suggestion.categories, ...keptForbidden])],
              reviewed: false,
              reviewedBy: null,
              reviewedAt: null,
              available: true,
              updatedAt: new Date(),
            })
            .where(eq(connectorTools.id, old.id));
          changed.push(name);
          await this.log(actor, "connector.tool_changed", row, { tool: name, wasReviewed: old.reviewed }, tx);
        } else if (!old.available || old.title !== title) {
          titleChanged ||= old.title !== title;
          await tx.update(connectorTools).set({ available: true, title, updatedAt: new Date() }).where(eq(connectorTools.id, old.id));
          if (!old.available) added.push(name);
        }
      }
      for (const t of existing) {
        if (!seen.has(t.name) && t.available) {
          await tx.update(connectorTools).set({ available: false, updatedAt: new Date() }).where(eq(connectorTools.id, t.id));
          removed.push(t.name);
        }
      }
      await tx.update(connectors).set({ lastSyncAt: new Date(), lastSyncError: null }).where(eq(connectors.id, row.id));
      if (discoveryRevision && !titleChanged && !added.length && !changed.length && !removed.length) return false;
      await this.log(actor, "connector.synced", row, {
        tools: seen.size,
        offered: tools.length,
        added: added.length,
        changed: changed.length,
        removed: removed.length,
      }, tx);
      return true;
    });
    if (!publish) return { connector: row, tools: [], added, changed, removed };
    this.app.realtime.toAll({ type: "connector.changed", connectorId: row.id, deleted: false });
    const fresh = await this.load(row.id);
    return { connector: fresh, tools: await this.listTools(row.id), added, changed, removed };
  }

  async listTools(connectorId: string): Promise<ConnectorTool[]> {
    const rows = await this.app.db
      .select()
      .from(connectorTools)
      .where(eq(connectorTools.connectorId, connectorId))
      .orderBy(connectorTools.name);
    return rows.map(toConnectorTool);
  }

  async reviewTool(user: UserRow, connectorId: string, toolId: string, input: ReviewConnectorToolRequest): Promise<ConnectorTool> {
    const row = await this.load(connectorId);
    const [tool] = await this.app.db
      .select()
      .from(connectorTools)
      .where(and(eq(connectorTools.id, toolId), eq(connectorTools.connectorId, connectorId)));
    if (!tool) throw notFound("Verktyget");
    const stale = "Verktyget har ändrats eller tagits bort. Ladda om verktygslistan och granska på nytt.";
    if (!tool.available) throw conflict(stale);
    const reviewed = input.reviewed ?? true;
    const [updated] = await this.app.db
      .update(connectorTools)
      .set({
        ...(input.toolClass !== undefined ? { toolClass: input.toolClass } : {}),
        ...(input.categories !== undefined ? { categories: [...new Set(input.categories)] } : {}),
        reviewed,
        reviewedBy: reviewed ? user.id : null,
        reviewedAt: reviewed ? new Date() : null,
        // What was reviewed, so a later change shows as changedSinceReview with the old text.
        ...(reviewed ? { reviewedHash: tool.contentHash, reviewedDescription: tool.description } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(connectorTools.id, tool.id), eq(connectorTools.connectorId, connectorId),
        eq(connectorTools.available, true), eq(connectorTools.contentHash, tool.contentHash)))
      .returning();
    if (!updated) throw conflict(stale);
    await this.log({ type: "user", user }, "connector.tool_reviewed", row, {
      tool: tool.name,
      toolClass: updated.toolClass,
      categories: updated.categories,
      reviewed,
    });
    this.app.realtime.toAll({ type: "connector.changed", connectorId: row.id, deleted: false });
    return toConnectorTool(updated);
  }

  /**
   * "Godta appens märkning": reviews every available tool no admin has reviewed yet as the server
   * labels it (suggestFromAnnotations), recorded like a single review. Never less cautious than what
   * is stored: write wins over read and stored categories stay (never-allowed mappings included).
   * A tool whose content changes later drops its review as usual. One activity entry for the lot.
   */
  async acceptSuggestions(user: UserRow, connectorId: string): Promise<AcceptConnectorToolsResponse> {
    const row = await this.load(connectorId);
    const counts = { reviewed: 0, reads: 0, writes: 0, forbidden: 0 };
    // One at a time with syncs of the same connector, so a tool list arriving meanwhile is not overwritten.
    const prev = this.syncing.get(row.id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() =>
      this.app.db.transaction(async (tx) => {
        const pending = await tx
          .select()
          .from(connectorTools)
          .where(and(eq(connectorTools.connectorId, row.id), eq(connectorTools.available, true), eq(connectorTools.reviewed, false)))
          .for("update");
        const now = new Date();
        for (const tool of pending) {
          const toolClass = tool.toolClass === "write" || tool.suggestedClass === "write" ? "write" : "read";
          const categories = [...new Set<ActionCategory>([...tool.suggestedCategories, ...tool.categories])];
          await tx
            .update(connectorTools)
            .set({
              toolClass,
              categories,
              reviewed: true,
              reviewedBy: user.id,
              reviewedAt: now,
              reviewedHash: tool.contentHash,
              reviewedDescription: tool.description,
              updatedAt: now,
            })
            .where(eq(connectorTools.id, tool.id));
          counts.reviewed++;
          if (isForbidden(categories)) counts.forbidden++;
          else if (toolClass === "read") counts.reads++;
          else counts.writes++;
        }
        if (counts.reviewed > 0) {
          await this.log({ type: "user", user }, "connector.tools_reviewed", row, { count: counts.reviewed, reads: counts.reads, writes: counts.writes, forbidden: counts.forbidden }, tx);
        }
      }),
    );
    this.syncing.set(row.id, next);
    try {
      await next;
    } finally {
      if (this.syncing.get(row.id) === next) this.syncing.delete(row.id);
    }
    if (counts.reviewed > 0) {
      this.app.realtime.toAll({ type: "connector.changed", connectorId: row.id, deleted: false });
      await this.publishBotsUsing(row.id);
    }
    return { tools: await this.listTools(row.id), ...counts };
  }

  /** Who would be affected by deleting or changing a connector: public facts only (U-04). */
  async usage(connectorId: string): Promise<ConnectorUsageResponse> {
    const row = await this.load(connectorId);
    // Shared credentials: every active person counts as connected (M7: a deactivated person is not).
    const [count] = isSharedAuth(row.authMode)
      ? await this.app.db
          .select({ n: sql<number>`count(*)::int` })
          .from(users)
          .where(isNull(users.deactivatedAt))
      : await this.app.db
          .select({ n: sql<number>`count(*)::int` })
          .from(connectorConnections)
          .innerJoin(users, eq(users.id, connectorConnections.userId))
          .where(and(eq(connectorConnections.connectorId, row.id), isNull(users.deactivatedAt)));
    const botRows = await this.app.db
      .select({ botId: bots.id, name: bots.name, ownerId: users.id, ownerName: users.name, access: botConnectors.access })
      .from(botConnectors)
      .innerJoin(bots, eq(bots.id, botConnectors.botId))
      .innerJoin(users, eq(users.id, bots.ownerId))
      .where(and(eq(botConnectors.connectorId, row.id), ne(botConnectors.access, "off")))
      .orderBy(sql`lower(${users.name})`, sql`lower(${bots.name})`);
    return {
      connectedUsers: count?.n ?? 0,
      bots: botRows.map((b) => ({ ...b, access: b.access as "read" | "read_write" })),
    };
  }

  // ---------------------------------------------------------------- bots

  async access(botId: string, connectorId: string): Promise<ConnectorAccess> {
    return (await this.accessAndWriteRule(botId, connectorId)).access;
  }

  private async accessAndWriteRule(botId: string, connectorId: string): Promise<{ access: ConnectorAccess; writeRule: ConnectorWriteRule }> {
    const [row] = await this.app.db
      .select({ access: botConnectors.access, writeRule: botConnectors.writeRule })
      .from(botConnectors)
      .where(and(eq(botConnectors.botId, botId), eq(botConnectors.connectorId, connectorId)));
    return { access: row?.access ?? "off", writeRule: row?.access === "read_write" ? row.writeRule : "ask" };
  }

  /**
   * The bot's access to a connector. Called for the owner's own choice (PUT /bots/:id/connectors, which
   * always passes `writeRule`) and from update_bot after the owner's yes on a card (which never does,
   * L-08). Without `writeRule` a bot that stays at read_write keeps its setting and anything else gets
   * "ask": that path can never bring "allow" back or give it anew.
   */
  async setAccess(
    user: UserRow,
    bot: BotRow,
    connectorId: string,
    access: ConnectorAccess,
    writeRule?: ConnectorWriteRule,
  ): Promise<void> {
    const row = await this.load(connectorId);
    const kept = writeRule === undefined && access === "read_write" ? (await this.accessAndWriteRule(bot.id, row.id)).writeRule : "ask";
    const rule: ConnectorWriteRule = access === "read_write" ? (writeRule ?? kept) : "ask";
    await this.app.db
      .insert(botConnectors)
      .values({ botId: bot.id, connectorId: row.id, access, writeRule: rule })
      .onConflictDoUpdate({
        target: [botConnectors.botId, botConnectors.connectorId],
        set: { access, writeRule: rule, updatedAt: new Date() },
      });
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type: "bot.connector_access",
      objectType: "connector",
      objectId: row.id,
      botId: bot.id,
      ownerId: bot.ownerId,
      payload: { access, writeRule: rule },
    });
    await publishBot(this.app, bot.id);
  }

  /** Every connector as seen from this bot (owner's view): access, owner's status, tools. */
  async botConnectors(bot: BotRow): Promise<BotConnector[]> {
    const all = await this.app.db.select().from(connectors).orderBy(sql`lower(${connectors.name})`);
    const appIds = await this.appIds();
    const out: BotConnector[] = [];
    for (const row of all) out.push(await this.botConnector(bot, row, appIds));
    return out;
  }

  async botConnector(bot: BotRow, row: ConnectorRow, appIds?: Map<string, string>): Promise<BotConnector> {
    const [connector, { access, writeRule }, toolRows] = await Promise.all([
      this.toPersonal(row, bot.ownerId, appIds),
      this.accessAndWriteRule(bot.id, row.id),
      this.app.db
        .select()
        .from(connectorTools)
        .where(and(eq(connectorTools.connectorId, row.id), eq(connectorTools.available, true)))
        .orderBy(connectorTools.name),
    ]);
    const connected = connector.status === "connected" || connector.status === "needs_auth";
    const tools = [];
    for (const t of toolRows) {
      const tool = this.toolFromRow(t, row);
      const reachable = row.enabled && connected && accessAllows(access, tool.toolClass);
      tools.push(await this.app.gateway.describe(bot.id, tool, reachable));
    }
    return { connector, access, writeRule, tools };
  }

  /**
   * Speed: opens the MCP sessions a bot's next run will use while its owner writes — every connector the
   * bot has access to that is on and that the owner is connected to (refreshing an OAuth token on the
   * way). No tool is called, nothing goes to the activity log, failures are swallowed, and a rejected
   * sign-in leaves the connection's status alone. At most once a minute per bot, a few bots at a time,
   * one connection at a time each (the pool already joins attempts for the same connection).
   * Returns how many sessions are open afterwards, or null when nothing was done (throttled).
   */
  async warmBot(bot: { id: string; ownerId: string }): Promise<number | null> {
    const now = Date.now();
    const last = this.warmedAt.get(bot.id);
    if ((last !== undefined && now - last < WARM_INTERVAL_MS) || this.warmRunning >= WARM_MAX_CONCURRENT) return null;
    this.warmedAt.set(bot.id, now);
    if (this.warmedAt.size > 1000) for (const [k, at] of this.warmedAt) if (now - at >= WARM_INTERVAL_MS) this.warmedAt.delete(k);
    this.warmRunning++;
    try {
      const rows = await this.app.db
        .select({ connector: connectors, status: connectorConnections.status })
        .from(botConnectors)
        .innerJoin(connectors, eq(connectors.id, botConnectors.connectorId))
        .leftJoin(
          connectorConnections,
          and(eq(connectorConnections.connectorId, connectors.id), eq(connectorConnections.userId, bot.ownerId)),
        )
        .where(and(eq(botConnectors.botId, bot.id), ne(botConnectors.access, "off"), eq(connectors.enabled, true)));
      let open = 0;
      for (const r of rows) {
        if (!isSharedAuth(r.connector.authMode) && r.status !== "connected") continue;
        try {
          await this.pool.warm(r.connector.id, bot.ownerId);
          open++;
        } catch {
          // Nothing to do: the run's own call reports the problem as usual.
        }
      }
      return open;
    } finally {
      this.warmRunning--;
    }
  }

  /**
   * Connector tools the model may be offered for this bot: connector enabled, owner connected
   * (or needing a new sign-in, so the bot can tell them), access allows the tool's class.
   */
  async toolsForBot(botId: string, ownerId: string): Promise<RegisteredTool[]> {
    const rows = await this.app.db
      .select({ tool: connectorTools, connector: connectors, access: botConnectors.access })
      .from(botConnectors)
      .innerJoin(connectors, eq(connectors.id, botConnectors.connectorId))
      .leftJoin(
        connectorConnections,
        and(eq(connectorConnections.connectorId, connectors.id), eq(connectorConnections.userId, ownerId)),
      )
      .innerJoin(connectorTools, eq(connectorTools.connectorId, connectors.id))
      .where(
        and(
          eq(botConnectors.botId, botId),
          ne(botConnectors.access, "off"),
          eq(connectors.enabled, true),
          eq(connectorTools.available, true),
          // Shared credentials need no connection row; personal ones do.
          or(inArray(connectors.authMode, SHARED_AUTH_MODES), isNotNull(connectorConnections.userId)),
        ),
      )
      .orderBy(connectors.name, connectorTools.name);
    return rows
      .filter((r) => accessAllows(r.access, effectiveClassification(r.tool).toolClass))
      .map((r) => this.toolFromRow(r.tool, r.connector));
  }

  /**
   * Resolves a model-facing connector tool name for a bot. `refusal` explains why it cannot
   * be used; `needsAuth` means the owner must sign in again. The tool is returned in every
   * case so the gateway can apply never-allowed categories first.
   */
  async resolveForBot(
    botId: string,
    ownerId: string,
    modelName: string,
  ): Promise<{
    tool: RegisteredTool;
    connector: ConnectorRow;
    refusal: string | null;
    refusalCode: ToolCallErrorCode;
    needsAuth: boolean;
  } | null> {
    const [r] = await this.app.db
      .select({ tool: connectorTools, connector: connectors })
      .from(connectorTools)
      .innerJoin(connectors, eq(connectors.id, connectorTools.connectorId))
      .where(eq(connectorTools.modelName, modelName));
    if (!r) return null;
    const tool = this.toolFromRow(r.tool, r.connector);
    const name = r.connector.name;
    const base = { tool, connector: r.connector, needsAuth: false };
    const refuse = (refusal: string, refusalCode: ToolCallErrorCode) => ({ ...base, refusal, refusalCode });
    if (!r.connector.enabled) return refuse(`Kopplingen ${name} är avstängd av en admin.`, "connector_disabled");
    if (!r.tool.available) return refuse(`Verktyget finns inte längre hos ${name}.`, "connector_tool_unavailable");
    const access = await this.access(botId, r.connector.id);
    if (access === "off") return refuse(`Boten har inte tillgång till ${name}.`, "connector_no_access");
    if (!accessAllows(access, tool.toolClass)) {
      return refuse(`Boten får bara läsa från ${name}, inte ändra något där.`, "connector_read_only");
    }
    if (isSharedAuth(r.connector.authMode)) return { ...base, refusal: null, refusalCode: "connector_needs_auth" };
    const conn = await this.connection(r.connector.id, ownerId);
    if (!conn) return refuse(`Ägaren har inte kopplat sitt konto hos ${name}.`, "connector_not_connected");
    if (conn.status === "needs_auth") return { ...base, refusal: null, refusalCode: "connector_needs_auth", needsAuth: true };
    return { ...base, refusal: null, refusalCode: "connector_needs_auth" };
  }

  /** Looks up a connector tool by model name with no access checks (approval cards). */
  async toolByModelName(modelName: string): Promise<RegisteredTool | null> {
    const [r] = await this.app.db
      .select({ tool: connectorTools, connector: connectors })
      .from(connectorTools)
      .innerJoin(connectors, eq(connectors.id, connectorTools.connectorId))
      .where(eq(connectorTools.modelName, modelName));
    return r ? this.toolFromRow(r.tool, r.connector) : null;
  }

  /** The text the bot posts in its thread when a connector needs the owner to sign in again. */
  needsAuthText(name: string): string {
    return `Jag kommer inte åt ${name} just nu: inloggningen behöver förnyas. Gå till Appar och koppla om ditt konto hos ${name}, så kan jag fortsätta.`;
  }

  /** The bot tells its owner in the thread (once per run and connector). */
  async tellOwnerNeedsAuth(ctx: { botId: string; ownerId: string; threadId: string; runId: string }, name: string): Promise<void> {
    const text = this.needsAuthText(name);
    const [already] = await this.app.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.runId, ctx.runId), eq(messages.text, text)))
      .limit(1);
    if (already) return;
    const row = await insertMessageRow(this.app.db, {
      threadId: ctx.threadId,
      senderType: "bot",
      senderBotId: ctx.botId,
      text,
      runId: ctx.runId,
    });
    publishMessageCreated(this.app, { id: ctx.botId, ownerId: ctx.ownerId }, row);
    const [connector] = await this.app.db.select({ id: connectors.id }).from(connectors).where(eq(connectors.name, name)).limit(1);
    if (connector) await this.notifyNeedsAuth(ctx.ownerId, ctx.botId, name, connector.id);
  }

  toolFromRow(row: ConnectorToolRow, connector: ConnectorRow): RegisteredTool {
    const eff = effectiveClassification(row);
    const label = row.title ?? row.name;
    const validate = this.compile(row);
    const summarize = (args: Record<string, unknown>) =>
      [
        `${connector.name}: ${label}`,
        ...(row.reviewed ? [] : ["(Verktyget är inte granskat av en admin ännu, så jag frågar först.)"]),
        "",
        "Uppgifter som skickas:",
        formatArgs(args),
      ].join("\n");
    const editorial = editorialOperation(connector, row);
    const hubReader = connector.kind === "remote" && connector.url === "https://hub.notisen.se/api/mcp" &&
      row.name === "article" && row.reviewed && row.reviewedHash === row.contentHash &&
      row.annotations.readOnlyHint === true && row.annotations.destructiveHint !== true &&
      eff.toolClass === "read" && eff.categories.length === 0;
    return {
      name: row.modelName,
      // The gateway puts "[connector name] " in front of this for the model only. A tool that writes and takes a
      // file as base64 also says how a workspace file is given (file-args.ts).
      description: eff.toolClass === "write" ? `${row.description ?? ""}${fileArgHint(row.inputSchema)}`.trim() || row.description : row.description,
      title: row.title,
      schema: z.record(z.string(), z.unknown()).superRefine((v, ctx) => {
        for (const issue of validate(v)) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }),
      jsonSchema: row.inputSchema,
      toolClass: eff.toolClass,
      categories: eff.categories,
      returnsExternalContent: true,
      writesMemory: false,
      connector: {
        id: connector.id,
        name: connector.name,
        // Only the card's wording: the categories (send_external) and the rule are unchanged.
        internal: row.reviewed && row.annotations.openWorldHint === false,
        parallelRead: row.annotations.destructiveHint === false && row.annotations.idempotentHint === true &&
          !eff.categories.length && verifiedRemoteRead(connector, row, eff.toolClass, editorial),
        localDraft: row.name === "create_draft" && row.reviewed && row.contentHash === row.reviewedHash &&
          row.annotations.destructiveHint !== true && row.annotations.openWorldHint !== true &&
          eff.toolClass === "write" && eff.categories.length === 0,
        mailSource: /^https:\/\/gmailmcp\.googleapis\.com(?::443)?(?:\/|$)/i.test(connector.url ?? "") ||
          /(?:gmail|outlook|imap|mailbox|inkorg|e-?post|\bmail\b)/i.test([connector.slug, connector.name, row.name.replaceAll("_", " ")].join(" ")),
        editorial,
        sourceReader: hubReader ? "hub"
          : editorial === "riks.inspect" && eff.toolClass === "read" && !eff.categories.length ? "riks"
          : editorial === "gmail.read" && (row.name === "get_thread" || row.name === "search_threads") ? "gmail" : undefined,
        relay: connector.kind === "remote" && connector.authMode === "user_secret" &&
          connector.url === "https://relay.notisen.se/mcp" && row.reviewed && row.reviewedHash &&
          row.contentHash === row.reviewedHash && (row.name === "get_post" || row.name === "list_posts" || row.name === "unpublish_post" ||
            ((row.name === "edit_published_post" || row.name === "replace_post_image") && row.annotations.destructiveHint !== true))
          ? row.name : undefined,
        reviewedHash: row.reviewedHash,
      },
      reviewed: row.reviewed,
      changedSinceReview: !row.reviewed && row.reviewedHash !== null && row.reviewedHash !== row.contentHash,
      // The usual default from class and categories: unreviewed tools carry send_external and
      // so ask; a reviewed write tool without categories (e.g. "skapa utkast") is allowed.
      statusLine: () => `Använder ${connector.name} …`,
      summarize,
      describeForApproval: async (args) => summarize(args),
      execute: (args, ctx) => this.execute(connector, row, args, ctx, eff.toolClass),
    };
  }

  /** Validates against the server's JSON schema; issues carry a field path and a Swedish message. */
  private compile(row: ConnectorToolRow): (v: unknown) => SchemaIssue[] {
    try {
      return compileSchema(this.validator, row.inputSchema);
    } catch {
      return () => []; // a schema Ajv cannot compile: the server validates instead
    }
  }

  /** Runs a connector tool with the bot owner's credentials (S-05) — never anyone else's. */
  private async execute(
    connector: ConnectorRow,
    row: ConnectorToolRow,
    args: Record<string, unknown>,
    ctx: ToolContext,
    toolClass: string,
  ): Promise<string | ToolOutput> {
    const cfg = this.app.config.connectors;
    // A file from the owner's workspace as an argument (file-args.ts): only its reference has been shown and
    // recorded; the content is put in here, for this call alone.
    const operation = editorialOperation(connector, row);
    let sent = args;
    if (hasFileRefs(args)) {
      if (toolClass !== "write") {
        throw new ToolError(
          `En fil ur arbetsytan kan bara skickas med ett verktyg som skriver, och ${row.name} i ${connector.name} är inställt som läsande.`,
        );
      }
      sent = await expandFileRefs(args, this.app.config.dataDir, ctx.ownerId, { bildUpload: operation === "bild.upload" });
    }
    let result: unknown;
    try {
      const params = [connector.id, ctx.ownerId, row.name, sent, ctx.signal] as const;
      // Only replay a read when the admin's classification and the original
      // definition agree. The pinned search already has a verified read contract.
      // Don't replay even a misclassified known mutation.
      const verifiedRead = verifiedRemoteRead(connector, row, toolClass, operation);
      const pinnedSearch = operation === "leif.search" && row.annotations.readOnlyHint !== false &&
        row.annotations.idempotentHint !== false;
      result = pinnedSearch || verifiedRead ? await this.pool.callTool(...params, {
        configVersion: connector.configVersion,
        canRetry: async () => {
          const current = await this.resolveForBot(ctx.botId, ctx.ownerId, row.modelName);
          if (!current || current.refusal || current.needsAuth || current.connector.id !== connector.id ||
              current.connector.configVersion !== connector.configVersion || !current.tool.connector ||
              current.tool.connector.editorial !== operation || !current.tool.reviewed ||
              current.tool.connector.reviewedHash !== row.reviewedHash || current.tool.toolClass !== toolClass ||
              current.tool.categories.length !== row.categories.length ||
              current.tool.categories.some(category => !row.categories.includes(category))) return false;
          const rule = await this.app.gateway.effectiveRule(ctx.botId, current.tool);
          return rule.enabled && rule.rule === "allow";
        },
      }) : await this.pool.callTool(...params);
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      const needsAuth =
        err instanceof NeedsAuthError ||
        (!isSharedAuth(connector.authMode) && (await this.connection(connector.id, ctx.ownerId))?.status === "needs_auth");
      if (needsAuth) {
        await this.tellOwnerNeedsAuth(ctx, connector.name);
        throw new ToolError(`${connector.name} kräver att ägaren loggar in igen. Be ägaren koppla om kontot under Appar.`, {
          code: "connector_needs_auth",
        });
      }
      if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) {
        const check = operation === "bild.upload" ? " Bilden kan ha sparats. Kontrollera Bildnotisen före nytt försök." : "";
        throw new ToolError(`${connector.name} svarade inte inom ${Math.round(cfg.toolTimeoutMs / 1000)} sekunder.${check}`, {
          code: "connector_timeout",
        });
      }
      if (err instanceof ConnectorUnavailableError) throw new ToolError(err.message, { code: err.code });
      if (isConnectionError(err)) {
        throw new ToolError(`Anslutningen till ${connector.name} bröts under anropet. Det är oklart om åtgärden hann utföras.`, {
          code: "connector_connection_lost",
        });
      }
      throw new ToolError(`Anropet till ${connector.name} misslyckades: ${describeError(err).slice(0, 300)}`, {
        code: "connector_unreachable",
      });
    }
    // A verified, server-only status lookup parses complete pages. Never send these
    // larger bodies into model context or chat. A truncated page is inconclusive.
    const statusPage = ctx.relayStatusRead && (row.name === "list_posts" || row.name === "get_post");
    const casePage = ctx.caseRead && (
      (connector.slug === "relay" && ["list_account_comments", "get_post_comments", "list_posts", "get_post"].includes(row.name)) ||
      (connector.slug === "bildhantering" && ["search_images", "get_image"].includes(row.name)) ||
      (connector.slug === "hub" && ["article", "error_report", "error_reports"].includes(row.name)));
    // Pinned, reviewed article tools need the complete JSON to prove identity.
    // Apply the usual cap before returning any text, including connector errors.
    const article = ctx.collect || operation === "riks.inspect" || operation === "riks.draft" || operation === "hub.inspect";
    const limit = statusPage || casePage ? 240_000 : cfg.resultMaxChars;
    const formatted = formatToolResult(result, article ? Number.MAX_SAFE_INTEGER : limit);
    const text = article ? cap(formatted.text, limit) : formatted.text;
    const { isError, empty } = formatted;
    if (isError) throw new ToolError(statusPage ? "Relay kunde inte kontrollera Facebookstatus." :
      `${connector.name} svarade med ett fel: ${text}`, { external: true, code: "connector_error" });
    if (operation === "bild.upload" && result && typeof result === "object" && "structuredContent" in result) {
      try {
        // Expose the actual public_id to the bot, not just the internal UUID in the display text.
        return cap(JSON.stringify({ image: bildReceipt(result) }), limit);
      } catch {
        throw new ToolError("Kunde inte bekräfta bild-ID. Kontrollera Bildnotisen innan du försöker igen.", { code: "connector_error" });
      }
    }
    // Gmail can return a genuine empty result as JSON. A missing payload carries no such evidence.
    if (empty && operation === "gmail.read") {
      throw new ToolError(`${connector.name} saknade ett läsbart svar. Antalet träffar är okänt.`, { code: "connector_error" });
    }
    if (ctx.collect) return { text, imageIds: [], articleReceipt: collectReceipt(row.modelName, args, formatted.text, ctx.ownerId) };
    if (article && formatted.text.length > limit) {
      const articleReceipt = editorialReceipt(operation, args, formatted.text, ctx.ownerId);
      if (articleReceipt) return { text, imageIds: [], articleReceipt };
    }
    return text;
  }

  // ---------------------------------------------------------------- helpers

  private async botsUsing(connectorId: string): Promise<string[]> {
    const rows = await this.app.db
      .select({ id: botConnectors.botId })
      .from(botConnectors)
      .where(and(eq(botConnectors.connectorId, connectorId), ne(botConnectors.access, "off")));
    return rows.map((r) => r.id);
  }

  private async publishBotsUsing(connectorId: string): Promise<void> {
    for (const id of await this.botsUsing(connectorId)) await publishBot(this.app, id);
  }

  /** The person's bots with access to the connector (their attention state may change). */
  private async publishBotsOf(connectorId: string, userId: string): Promise<void> {
    const rows = await this.app.db
      .select({ id: bots.id })
      .from(botConnectors)
      .innerJoin(bots, eq(bots.id, botConnectors.botId))
      .where(and(eq(botConnectors.connectorId, connectorId), eq(bots.ownerId, userId), ne(botConnectors.access, "off")));
    for (const r of rows) await publishBot(this.app, r.id);
  }

  private async log(
    actor: Actor,
    type: AnyActivityEventType,
    row: ConnectorRow,
    payload: Record<string, unknown>,
    db: Parameters<typeof logActivity>[0] = this.app.db,
    ownerId: string | null = null,
  ): Promise<void> {
    await logActivity(db, {
      actorType: actor.type,
      actorId: actor.type === "user" ? actor.user.id : null,
      type,
      objectType: "connector",
      objectId: row.id,
      ownerId,
      payload: { connector: row.slug, ...payload },
    });
  }
}

/** Auth modes where one set of credentials (or none) is used for everyone: no per-person connection. */
export const SHARED_AUTH_MODES: ConnectorAuthMode[] = ["none", "shared_secret"];
export function isSharedAuth(mode: ConnectorAuthMode): boolean {
  return SHARED_AUTH_MODES.includes(mode);
}

/**
 * auth.prefix in requests: omitted or null = the default ("Bearer" for the Authorization header,
 * none for other headers); "" = no prefix; any other text is used as is.
 */
function resolvePrefix(input: string | null | undefined, mode: ConnectorAuthMode, headerName: string | null): string | null {
  if (mode !== "shared_secret" && mode !== "user_secret") return null;
  if (input === undefined || input === null) return defaultPrefix(mode, headerName);
  return input;
}

/** Same server, whatever case or trailing slash the stored address has (as the app's sameConnectorUrl). */
function normalizeUrl(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, "");
}

/** Only the host name of a server address: the rest (path, query) may carry a key and stays with admins. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

function defaultPrefix(mode: string, headerName: string | null): string | null {
  if (mode !== "shared_secret" && mode !== "user_secret") return null;
  return !headerName || headerName.toLowerCase() === "authorization" ? "Bearer" : null;
}

function pickAnnotations(a: unknown): Record<string, unknown> & { title?: string } {
  const src = (a ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
    if (typeof src[k] === "boolean") out[k] = src[k];
  }
  if (typeof src.title === "string") out.title = cleanText(src.title, 200);
  return out as Record<string, unknown> & { title?: string };
}

// Leif adds examples to the category hint as new beats are introduced.
// Keep serving the approved schema verbatim, never forward unchecked prose
// to the model. Changes to required fields, enums, annotations, the tool
// description or any other input still follow the normal review process.
function onlyLeifBeatHelpChanged(old: ConnectorToolRow, incoming: Record<string, unknown>, description: string, annotations: unknown) {
  function beat(schema: Record<string, unknown>) {
    const fields = schema.properties;
    if (!fields || typeof fields !== "object" || !("beat" in fields)) return;
    const field = fields.beat;
    if (field && typeof field === "object" && "description" in field && typeof field.description === "string" &&
        "type" in field && field.type === "string") return field;
  }
  const prior = beat(old.inputSchema);
  const next = beat(incoming);
  if (!prior || !next || prior.description === next.description) return false;
  const candidate = structuredClone(incoming);
  beat(candidate)!.description = prior.description;
  return toolContentHash({ description, inputSchema: candidate, annotations }) === old.contentHash;
}

function sanitizeSchema(schema: unknown, maxChars: number): Record<string, unknown> {
  const cleaned = cleanJson(schema ?? {}) as Record<string, unknown>;
  const obj = cleaned && typeof cleaned === "object" && !Array.isArray(cleaned) ? cleaned : {};
  if (JSON.stringify(obj).length > maxChars) {
    return { type: "object", description: "(Serverns schema var för stort och har tagits bort.)" };
  }
  return { ...obj, type: "object" };
}

function formatArgs(args: Record<string, unknown>): string {
  const text = JSON.stringify(args, null, 2);
  return text.length > 4000 ? `${text.slice(0, 4000)}\n…` : text;
}

export function toConnectorTool(t: ConnectorToolRow): ConnectorTool {
  const eff = effectiveClassification(t);
  return {
    id: t.id,
    connectorId: t.connectorId,
    name: t.name,
    modelName: t.modelName,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: t.annotations,
    suggestedClass: t.suggestedClass,
    suggestedCategories: t.suggestedCategories,
    toolClass: t.toolClass,
    categories: t.categories,
    reviewed: t.reviewed,
    reviewedBy: t.reviewedBy,
    reviewedAt: isoOrNull(t.reviewedAt),
    effectiveClass: eff.toolClass,
    effectiveCategories: eff.categories,
    forbidden: isForbidden(eff.categories),
    available: t.available,
    changedSinceReview: t.reviewedHash !== null && t.reviewedHash !== t.contentHash,
    previousDescription: t.reviewedDescription,
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
  };
}
