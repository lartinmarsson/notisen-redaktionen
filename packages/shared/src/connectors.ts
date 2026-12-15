import { z } from "zod";
import { IdSchema, JsonObjectSchema, TimestampSchema } from "./common.js";
import { ActionCategorySchema, BotToolSchema, ToolClassSchema } from "./tools.js";
import { ToolLoadingSchema } from "./bots.js";

/**
 * Connectors ("Koppla appar"): MCP servers an admin adds once and each person connects
 * their own account to. A bot only ever uses its owner's connection (S-05).
 */

/** remote: an MCP server over HTTP. command: a local stdio server the hub starts (admin only). */
export const ConnectorKindSchema = z.enum(["remote", "command"]);
export type ConnectorKind = z.infer<typeof ConnectorKindSchema>;

/** auto: Streamable HTTP, falling back to the legacy HTTP+SSE transport. */
export const ConnectorTransportSchema = z.enum(["auto", "streamable_http", "sse"]);
export type ConnectorTransport = z.infer<typeof ConnectorTransportSchema>;

/**
 * none: no credentials. shared_secret: one header value the admin enters, used for everyone.
 * user_secret: each person enters their own key. oauth: each person signs in (OAuth 2.1 + PKCE).
 * Command connectors support none and user_secret (the key goes into an environment variable).
 */
export const ConnectorAuthModeSchema = z.enum(["none", "shared_secret", "user_secret", "oauth"]);
export type ConnectorAuthMode = z.infer<typeof ConnectorAuthModeSchema>;

/**
 * Per person: not_connected; needs_auth (sign-in expired/revoked, key rejected, or a sign-in
 * started but not finished); connected; disabled (the admin turned the connector off).
 */
export const ConnectionStatusSchema = z.enum(["not_connected", "needs_auth", "connected", "disabled"]);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

/** What a bot may use from a connector. Default off for every connector. */
export const ConnectorAccessSchema = z.enum(["off", "read", "read_write"]);
export type ConnectorAccess = z.infer<typeof ConnectorAccessSchema>;

/**
 * With access read_write, what the bot's write tools from the connector do when the owner has stored
 * no rule for the tool: ask (the usual defaults, "Läsa och skriva – fråga först") or allow ("Läsa och
 * skriva utan att fråga"). allow never covers a tool an admin has not reviewed, a tool that deletes,
 * pays, books or signs, or a never-allowed one (G-06); a rule stored per tool still wins. Only the
 * owner sets it (L-08): no tool can.
 */
export const ConnectorWriteRuleSchema = z.enum(["ask", "allow"]);
export type ConnectorWriteRule = z.infer<typeof ConnectorWriteRuleSchema>;

const ColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Färgen måste anges som #rrggbb");
export const ConnectorIconSchema = z.object({ initial: z.string().min(1).max(2), color: ColorSchema });
export type ConnectorIcon = z.infer<typeof ConnectorIconSchema>;

/** Header names: letters, digits and dashes. Values are secrets and never returned. */
const HeaderNameSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, "Ogiltigt namn på header");
const EnvNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "Ogiltigt namn på miljövariabel");

/** Short id used to namespace tool names offered to models: `<slug>__<tool>`. */
export const ConnectorSlugSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]{1,15}$/, "Kortnamnet ska vara 2–16 tecken: små bokstäver a–z och siffror, börja med en bokstav");

/** The connector as every person sees it, with their own connection status. */
export const ConnectorSchema = z.object({
  id: IdSchema,
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  icon: ConnectorIconSchema,
  kind: ConnectorKindSchema,
  authMode: ConnectorAuthModeSchema,
  enabled: z.boolean(),
  /** The requesting person's own status. */
  status: ConnectionStatusSchema,
  /** Swedish explanation for needs_auth (e.g. "Inloggningen har gått ut"). */
  statusMessage: z.string().nullable(),
  connectedAt: TimestampSchema.nullable(),
  /** For user_secret: what to ask the person for (e.g. "API-nyckel"). */
  secretLabel: z.string().nullable(),
  /** Tools currently offered by the server. */
  toolCount: z.number().int(),
  /**
   * The app this account slot belongs to: the id of the oldest connector with the same server
   * address (several accounts at one service = several connectors on one address); its own id
   * when it has no address or no sibling.
   */
  appId: IdSchema,
  /** The requesting person's own name for the account they connected here; null when unset or not connected. */
  accountLabel: z.string().nullable(),
  /**
   * The server's host name (e.g. gmailmcp.googleapis.com), never the rest of the address; null for
   * commands. The app uses it to know which ready-made app this is (its logo, and not offering it twice).
   */
  host: z.string().nullable(),
});
export type Connector = z.infer<typeof ConnectorSchema>;

/** Admin view. Secret values are never returned, only whether they are set. */
export const AdminConnectorSchema = z.object({
  id: IdSchema,
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  icon: ConnectorIconSchema,
  kind: ConnectorKindSchema,
  enabled: z.boolean(),
  /** Remote only. */
  url: z.string().nullable(),
  transport: ConnectorTransportSchema,
  /** The transport that worked last time (auto). */
  detectedTransport: z.enum(["streamable_http", "sse"]).nullable(),
  /** Names of the static headers sent to the server; their values are secret. */
  headerNames: z.array(z.string()),
  auth: z.object({
    mode: ConnectorAuthModeSchema,
    /** shared_secret / user_secret: header carrying the secret (default Authorization). */
    headerName: z.string().nullable(),
    /**
     * shared_secret / user_secret: the prefix sent before the secret, e.g. "Bearer"; "" = none
     * (the value is sent as is). null for modes without a secret header.
     */
    prefix: z.string().nullable(),
    /** user_secret: what people are asked for. */
    secretLabel: z.string().nullable(),
    hasSharedSecret: z.boolean(),
    oauth: z
      .object({
        scope: z.string().nullable(),
        /** Admin-entered client id; null means dynamic client registration. */
        clientId: z.string().nullable(),
        hasClientSecret: z.boolean(),
        /** True once the hub has registered itself with the server (dynamic registration). */
        hasRegisteredClient: z.boolean(),
      })
      .nullable(),
  }),
  /** Command only. Environment variable values are secret; only names are returned. */
  command: z
    .object({
      command: z.string(),
      args: z.array(z.string()),
      envNames: z.array(z.string()),
      /** user_secret: the variable each person's key is put in. */
      userSecretEnv: z.string().nullable(),
    })
    .nullable(),
  lastSyncAt: TimestampSchema.nullable(),
  /** Swedish error from the last tool sync, if it failed. */
  lastSyncError: z.string().nullable(),
  toolCount: z.number().int(),
  unreviewedCount: z.number().int(),
  /** As `Connector.appId`: connectors on the same server address are slots of one app. */
  appId: IdSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type AdminConnector = z.infer<typeof AdminConnectorSchema>;

const AuthInputSchema = z.object({
  mode: ConnectorAuthModeSchema,
  headerName: HeaderNameSchema.nullable().optional(),
  /**
   * Omitted or null = default ("Bearer" for the Authorization header, none for other headers);
   * "" = no prefix. On update, omitted keeps the stored prefix unless mode or header changes.
   */
  prefix: z.string().trim().max(20).nullable().optional(),
  secretLabel: z.string().trim().max(60).nullable().optional(),
  /** shared_secret: the value. Omit on update to keep the stored one. */
  secret: z.string().min(1).max(8000).optional(),
  oauth: z
    .object({
      scope: z.string().trim().max(500).nullable().optional(),
      /** Leave out for dynamic client registration. */
      clientId: z.string().trim().min(1).max(500).nullable().optional(),
      /** Omit on update to keep the stored one; null clears it. */
      clientSecret: z.string().min(1).max(2000).nullable().optional(),
      /** Create only, for an exact Google Workspace preset. Resolved entirely on the hub. */
      googleClientSourceId: IdSchema.optional(),
    })
    .optional(),
});

/** POST /admin/connectors */
export const CreateConnectorRequestSchema = z.object({
  name: z.string().trim().min(2).max(40),
  /** Derived from the name when left out. */
  slug: ConnectorSlugSchema.optional(),
  description: z.string().trim().max(500).nullable().optional(),
  icon: ConnectorIconSchema.optional(),
  kind: ConnectorKindSchema,
  enabled: z.boolean().optional(),
  url: z.url().max(2000).optional(),
  transport: ConnectorTransportSchema.optional(),
  /** Static headers sent with every request (values stored encrypted). */
  headers: z.record(HeaderNameSchema, z.string().max(8000)).optional(),
  auth: AuthInputSchema,
  command: z
    .object({
      command: z.string().trim().min(1).max(500),
      args: z.array(z.string().max(2000)).max(50).default([]),
      env: z.record(EnvNameSchema, z.string().max(8000)).default({}),
      userSecretEnv: EnvNameSchema.nullable().optional(),
    })
    .optional(),
});
export type CreateConnectorRequest = z.infer<typeof CreateConnectorRequestSchema>;

/**
 * PATCH /admin/connectors/:id — all fields optional. `headers` / `command.env` replace the
 * whole set when given. Changing url, transport, auth or command closes open sessions.
 */
export const UpdateConnectorRequestSchema = z.object({
  name: z.string().trim().min(2).max(40).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  icon: ConnectorIconSchema.optional(),
  enabled: z.boolean().optional(),
  url: z.url().max(2000).optional(),
  transport: ConnectorTransportSchema.optional(),
  headers: z.record(HeaderNameSchema, z.string().max(8000)).optional(),
  auth: AuthInputSchema.partial().optional(),
  command: z
    .object({
      command: z.string().trim().min(1).max(500).optional(),
      args: z.array(z.string().max(2000)).max(50).optional(),
      env: z.record(EnvNameSchema, z.string().max(8000)).optional(),
      userSecretEnv: EnvNameSchema.nullable().optional(),
    })
    .optional(),
});
export type UpdateConnectorRequest = z.infer<typeof UpdateConnectorRequestSchema>;

export const AdminConnectorResponseSchema = z.object({ connector: AdminConnectorSchema });
export type AdminConnectorResponse = z.infer<typeof AdminConnectorResponseSchema>;
export const AdminConnectorsResponseSchema = z.object({ connectors: z.array(AdminConnectorSchema) });
export type AdminConnectorsResponse = z.infer<typeof AdminConnectorsResponseSchema>;

/**
 * A tool as the server describes it, with the admin's classification. The server's
 * annotations are only a suggestion: until `reviewed` the tool is handled as
 * write + send_external (always asks), whatever the server claims.
 */
export const ConnectorToolSchema = z.object({
  id: IdSchema,
  connectorId: IdSchema,
  /** Name on the MCP server. */
  name: z.string(),
  /** Name offered to models: `<slug>__<name>`, within provider limits. */
  modelName: z.string(),
  title: z.string().nullable(),
  description: z.string(),
  inputSchema: JsonObjectSchema,
  annotations: JsonObjectSchema,
  suggestedClass: ToolClassSchema,
  suggestedCategories: z.array(ActionCategorySchema),
  toolClass: ToolClassSchema,
  categories: z.array(ActionCategorySchema),
  reviewed: z.boolean(),
  reviewedBy: IdSchema.nullable(),
  reviewedAt: TimestampSchema.nullable(),
  /** What the gateway applies now (write + send_external while unreviewed). */
  effectiveClass: ToolClassSchema,
  effectiveCategories: z.array(ActionCategorySchema),
  /** Mapped to a never-allowed category: refused whatever the rule. */
  forbidden: z.boolean(),
  /** False when the last sync no longer listed the tool. */
  available: z.boolean(),
  /**
   * True when the tool was reviewed once and the server has since changed its description,
   * schema or annotations (it is then unreviewed again). False after a new review.
   */
  changedSinceReview: z.boolean(),
  /** The description at the last review; null if the tool was never reviewed. */
  previousDescription: z.string().nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ConnectorTool = z.infer<typeof ConnectorToolSchema>;

export const ConnectorToolsResponseSchema = z.object({ tools: z.array(ConnectorToolSchema) });
export type ConnectorToolsResponse = z.infer<typeof ConnectorToolsResponseSchema>;
export const ConnectorToolResponseSchema = z.object({ tool: ConnectorToolSchema });
export type ConnectorToolResponse = z.infer<typeof ConnectorToolResponseSchema>;

/**
 * PATCH /admin/connectors/:id/tools/:toolId. Setting toolClass or categories marks the tool
 * reviewed unless `reviewed: false` is sent too.
 */
export const ReviewConnectorToolRequestSchema = z
  .object({
    toolClass: ToolClassSchema.optional(),
    categories: z.array(ActionCategorySchema).max(7).optional(),
    reviewed: z.boolean().optional(),
  })
  .refine((v) => v.toolClass !== undefined || v.categories !== undefined || v.reviewed !== undefined, "Ange något att ändra");
export type ReviewConnectorToolRequest = z.infer<typeof ReviewConnectorToolRequestSchema>;

/**
 * POST /admin/connectors/:id/tools/accept — "Godta appens märkning": every available tool not yet
 * reviewed is reviewed as the server labels it (never less cautious than what is stored, never-allowed
 * mappings kept). `reads` run without asking; `writes` follow each bot's setting; `forbidden` stay refused.
 */
export const AcceptConnectorToolsResponseSchema = z.object({
  tools: z.array(ConnectorToolSchema),
  reviewed: z.number().int(),
  reads: z.number().int(),
  writes: z.number().int(),
  forbidden: z.number().int(),
});
export type AcceptConnectorToolsResponse = z.infer<typeof AcceptConnectorToolsResponseSchema>;

/** POST /admin/connectors/:id/sync */
export const SyncConnectorResponseSchema = z.object({
  connector: AdminConnectorSchema,
  tools: z.array(ConnectorToolSchema),
  /** Tools whose description, schema or annotations changed and dropped back to unreviewed. */
  changed: z.array(z.string()),
  added: z.array(z.string()),
  removed: z.array(z.string()),
});
export type SyncConnectorResponse = z.infer<typeof SyncConnectorResponseSchema>;

/** The outcome of the first sync when a connector is created. */
export const CreateConnectorSyncSchema = z.object({
  ok: z.boolean(),
  /** Swedish error when the sync failed (also in connector.lastSyncError). */
  error: z.string().nullable(),
  added: z.array(z.string()),
  changed: z.array(z.string()),
  removed: z.array(z.string()),
});
export type CreateConnectorSync = z.infer<typeof CreateConnectorSyncSchema>;

/**
 * POST /admin/connectors (201 even when the first sync failed). `sync` is null when no sync
 * was attempted (oauth and user_secret connectors are synced on the first connection).
 */
export const CreateConnectorResponseSchema = AdminConnectorResponseSchema.extend({
  sync: CreateConnectorSyncSchema.nullable(),
});
export type CreateConnectorResponse = z.infer<typeof CreateConnectorResponseSchema>;

/** GET /admin/connectors/:id/usage — who would be affected by deleting or changing it. */
export const ConnectorUsageResponseSchema = z.object({
  /** People with a stored connection (connected or needing a new sign-in). */
  connectedUsers: z.number().int(),
  /** Bots with access other than "off"; only public facts about each bot (U-04). */
  bots: z.array(
    z.object({
      botId: IdSchema,
      name: z.string(),
      ownerId: IdSchema,
      ownerName: z.string(),
      access: z.enum(["read", "read_write"]),
    }),
  ),
});
export type ConnectorUsageResponse = z.infer<typeof ConnectorUsageResponseSchema>;

/** GET /connectors */
export const ConnectorsResponseSchema = z.object({ connectors: z.array(ConnectorSchema) });
export type ConnectorsResponse = z.infer<typeof ConnectorsResponseSchema>;

/** POST /connectors/:id/connect — `secret` is required for user_secret connectors. */
export const ConnectRequestSchema = z.object({ secret: z.string().min(1).max(8000).optional() });
export type ConnectRequest = z.infer<typeof ConnectRequestSchema>;

/**
 * For oauth connectors `authorizationUrl` is where to send the browser; the provider then
 * redirects to the hub's callback, which redirects back to the app. Otherwise null.
 */
export const ConnectResponseSchema = z.object({
  connector: ConnectorSchema,
  authorizationUrl: z.string().nullable(),
});
export type ConnectResponse = z.infer<typeof ConnectResponseSchema>;

export const ConnectorResponseSchema = z.object({ connector: ConnectorSchema });
export type ConnectorResponse = z.infer<typeof ConnectorResponseSchema>;

/** PATCH /connectors/:id/connection — your own name for the account you connected; null or "" clears it. */
export const UpdateConnectionRequestSchema = z.object({ label: z.string().trim().max(80).nullable() });
export type UpdateConnectionRequest = z.infer<typeof UpdateConnectionRequestSchema>;

/** POST /admin/connectors/:id/duplicate — one more account slot of the same app, under its own name. */
export const DuplicateConnectorRequestSchema = z.object({ name: z.string().trim().min(2).max(40) });
export type DuplicateConnectorRequest = z.infer<typeof DuplicateConnectorRequestSchema>;

/** A connector as seen from one bot: access level, the owner's status and the tools. */
export const BotConnectorSchema = z.object({
  connector: ConnectorSchema,
  access: ConnectorAccessSchema,
  /** Only meaningful with access read_write; "ask" otherwise. */
  writeRule: ConnectorWriteRuleSchema,
  /** The connector's available tools with this bot's rule (`BotTool.connectorId` set). */
  tools: z.array(BotToolSchema),
});
export type BotConnector = z.infer<typeof BotConnectorSchema>;

/**
 * M7 step B: how the bot's connector tools reach the model right now. `setting` is the bot's
 * toolLoading; `effective` is what runs use: "search" for setting "search", and for "auto" once
 * `connectorToolCount` exceeds `autoThresholdTools` (or their schemas exceed `autoThresholdTokens`).
 * With no offered connector tools it is always "all". UI text for "search": "Verktyg laddas vid behov (sökning)".
 */
export const BotToolLoadingSchema = z.object({
  setting: ToolLoadingSchema,
  effective: z.enum(["all", "search"]),
  /** Connector tools the model may use in an ordinary run (the ones that are offered). */
  connectorToolCount: z.number().int().min(0),
  /** Estimated tokens of those tools' schemas (what "all" puts in every model call). */
  connectorToolTokens: z.number().int().min(0),
  autoThresholdTools: z.number().int(),
  autoThresholdTokens: z.number().int(),
});
export type BotToolLoading = z.infer<typeof BotToolLoadingSchema>;

/**
 * GET /bots/:id/tools — `tools` holds the built-in tools (as before); `connectors` holds every
 * enabled connector with this bot's access and its tools, grouped for the app.
 */
export const BotToolsResponseSchema = z.object({
  tools: z.array(BotToolSchema),
  connectors: z.array(BotConnectorSchema),
  /** M7 step B. Always sent by this hub; optional so older responses and local copies still type-check. */
  toolLoading: BotToolLoadingSchema.optional(),
});
export type BotToolsResponse = z.infer<typeof BotToolsResponseSchema>;

/** GET /bots/:id/connectors */
export const BotConnectorsResponseSchema = z.object({ connectors: z.array(BotConnectorSchema) });
export type BotConnectorsResponse = z.infer<typeof BotConnectorsResponseSchema>;

/**
 * PUT /bots/:id/connectors/:connectorId (owner only). `writeRule` applies with access read_write and
 * is stored as "ask" otherwise; left out it is "ask", so only an explicit choice lets writes through.
 */
export const UpdateBotConnectorRequestSchema = z.object({
  access: ConnectorAccessSchema,
  writeRule: ConnectorWriteRuleSchema.optional(),
});
export type UpdateBotConnectorRequest = z.infer<typeof UpdateBotConnectorRequestSchema>;
export const BotConnectorResponseSchema = z.object({ connector: BotConnectorSchema });
export type BotConnectorResponse = z.infer<typeof BotConnectorResponseSchema>;
