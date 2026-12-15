import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const boolFromEnv = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const onByDefault = z
  .enum(["true", "false", "1", "0"])
  .default("true")
  .transform((v) => v === "true" || v === "1");

const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  /** dev: pick any user (local only); google: OpenID Connect with Google (M7, U-01). */
  AUTH_MODE: z.enum(["dev", "google"]).default("dev"),
  /** M7: the Google OAuth client (Google Cloud Console → Google Auth Platform → Clients, type "Web application"). */
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  /** The OpenID issuer; Google's own unless a test points it at the fake provider. */
  GOOGLE_OIDC_ISSUER: z.url().default("https://accounts.google.com"),
  /** Where Google sends the browser back. Default ${WEB_ORIGIN}/api/auth/google/callback (register exactly this). */
  AUTH_REDIRECT_URI: z.url().optional(),
  /** Comma-separated domains (company.se) whose Google Workspace members may join as members on first sign-in. */
  AUTH_ALLOWED_DOMAINS: z.string().default(""),
  /** Sign-in attempts per IP address and minute (Google start/callback, dev login). */
  LOGIN_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(20),
  /** Webhook deliveries per webhook and minute, and per IP address and minute. */
  WEBHOOK_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(120),
  /**
   * M7: proxies whose X-Forwarded-For / -Proto the hub believes: comma-separated IPs or CIDRs (the reverse
   * proxy and the app in front of the hub). Empty: none – the client address is the connection's.
   */
  TRUST_PROXY: z.string().default(""),
  /** Where the migrations are (the production image sets it; default apps/hub/drizzle). */
  MIGRATIONS_DIR: z.string().optional(),
  SECRETS_KEY: z
    .string({ error: "SECRETS_KEY saknas. Skapa en med: openssl rand -base64 32" })
    .refine((v) => Buffer.from(v, "base64").length === 32, {
      message: "SECRETS_KEY måste vara 32 byte, base64-kodad (openssl rand -base64 32)",
    }),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  COOKIE_SECURE: boolFromEnv,
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  DATA_DIR: z.string().default(path.join(repoRoot, "data")),
  PROVIDERS_FILE: z.string().default(path.join(repoRoot, "providers.local.json")),
  EMAIL_TRANSPORT: z.enum(["dev-outbox"]).default("dev-outbox"),
  APPROVAL_TTL_HOURS: z.coerce.number().positive().default(24),
  CONTEXT_HISTORY_TOKENS: z.coerce.number().int().positive().default(24000),
  /** M6 step C: how many of the latest earlier runs in the history carry their tool trace (0 = none). */
  CONTEXT_TOOL_TRACE_RUNS: z.coerce.number().int().min(0).default(5),
  /**
   * Speed: a finished run's turns (what it fetched included) are replayed word for word in the thread's next
   * runs for this many minutes (0 = never, the history carries only the short tool trace).
   */
  CONTEXT_RESULT_MINUTES: z.coerce.number().int().min(0).default(30),
  /** Speed: at most this many tokens of replayed runs; older ones fall back to the short trace. */
  CONTEXT_RESULT_TOKENS: z.coerce.number().int().min(0).default(12_000),
  /** Speed: stored run transcripts are deleted after this many hours. */
  TRANSCRIPT_RETENTION_HOURS: z.coerce.number().int().positive().default(24),
  /** Speed: a cheap model writes one line about what the bot is about to do while the answer is prepared. */
  QUICK_ACK: onByDefault,
  /** Long jobs: an answer after much work is checked against the task's goal; short of it, the bot goes on. */
  GOAL_CHECK: onByDefault,
  /** M1: after a person's run, lasting facts from their own messages are saved in the background (per bot: autoMemory). */
  AUTO_MEMORY: onByDefault,
  /** M1: the extraction runs this long after the thread's last such run (later runs push it ahead). */
  AUTO_MEMORY_DELAY_SEC: z.coerce.number().int().min(0).default(120),
  /** M2: about this many tokens of notes are always in the prompt; past that the rest are searched per turn. */
  MEMORY_PROFILE_TOKENS: z.coerce.number().int().min(0).default(1500),
  /** Speed: read-only tool calls from the same model turn run at the same time. */
  PARALLEL_TOOLS: onByDefault,
  /** R5: model steps per part of delegate_research (the last one writes the summary). */
  RESEARCH_PART_STEPS: z.coerce.number().int().min(2).max(60).default(15),
  /**
   * Speed: in search mode, connector tools the bot used in the thread during the last hours are offered
   * from the start, without a search_tools round (0 = off).
   */
  TOOL_SEARCH_REMEMBER_HOURS: z.coerce.number().int().min(0).default(24),
  WEB_FETCH_ALLOW_LOOPBACK: boolFromEnv,
  /** Web search (the tool web_search): a Serper key. Without it the tool is not offered. Never logged. */
  SEARCH_API_KEY: z.string().min(1).optional(),
  TRANSCRIPTION_URL: z.url().refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash && (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)));
  }, "Använd HTTPS eller en lokal transkriberingstjänst.").optional(),
  TRANSCRIPTION_MODEL: z.string().trim().min(1).max(128).optional(),
  TRANSCRIPTION_API_KEY: z.string().min(1).optional(),
  SEARCH_API_URL: z.url().default("https://google.serper.dev"),
  /**
   * The tool create_map: where the map tiles come from ({z}, {x}, {y} in the address) and where a place name is
   * looked up. The defaults are OpenStreetMap's own servers, whose usage policies the tool follows
   * (operations.osmfoundation.org/policies/tiles and /policies/nominatim). Another provider or an own
   * instance is a change here, not in the code.
   */
  MAP_TILE_URL: z
    .string()
    .refine((v) => ["{z}", "{x}", "{y}"].every((p) => v.includes(p)), { message: "MAP_TILE_URL ska innehålla {z}, {x} och {y}" })
    .default("https://tile.openstreetmap.org/{z}/{x}/{y}.png"),
  MAP_GEOCODE_URL: z.url().default("https://nominatim.openstreetmap.org/search"),
  /**
   * A trial, off unless set: the tool gmail_get_attachments fetches a mail's attachments through Gmail's ordinary
   * API with the Gmail app's own sign-in (Google's MCP server gives only their names). Google stops ordinary API
   * calls from AI agents on 2027-02-01; see gateway/tools/gmail-attachments.ts.
   */
  GMAIL_REST_ATTACHMENTS: boolFromEnv,
  GMAIL_API_URL: z.url().default("https://gmail.googleapis.com"),
  DEV_AUTH_ALLOW_REMOTE: boolFromEnv,
  LOG_LEVEL: z.string().default("info"),
  /** Where OAuth providers send people back after sign-in (must be registered with the provider). */
  OAUTH_REDIRECT_URI: z.url().optional(),
  /** Where the hub sends the browser after the OAuth callback. */
  /** Absolute URL, or a path relative to WEB_ORIGIN (default /kopplingar). */
  CONNECTOR_RETURN_URL: z.union([z.url(), z.string().regex(/^\/(?!\/)/, "ska vara en URL eller en sökväg som börjar med /")]).optional(),
  /**
   * A person who connects an app gets it turned on for their bots, and their new bots get their connected apps.
   * false: access is given per bot only.
   */
  CONNECTOR_AUTO_ACCESS: z
    .enum(["true", "false", "1", "0"])
    .default("true")
    .transform((v) => v === "true" || v === "1"),
  /** Command (stdio) connectors start processes on the hub's machine: off unless enabled. */
  CONNECTOR_COMMANDS_ENABLED: boolFromEnv,
  MCP_TOOL_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  MCP_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  MCP_SESSION_IDLE_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * 60_000),
  MCP_RESULT_MAX_CHARS: z.coerce.number().int().positive().default(20_000),
  /** B-07: wait before the one retry on the same model (then the tier's fallback). */
  PROVIDER_RETRY_DELAY_MS: z.coerce.number().int().min(0).default(1500),
  /** How often the routine scheduler looks for due routines; 0 turns it off (tests drive it). */
  SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(0).default(15_000),
  /** G-09 (milestone 9 step C): months the activity log and other pure log tables are kept; 0 keeps them forever. */
  ACTIVITY_RETENTION_MONTHS: z.coerce.number().int().min(0).max(1200).default(12),
  /** Days browser screenshots are kept; 0 keeps them forever. Those a parked run or an open card uses stay. */
  BROWSER_SCREENSHOT_RETENTION_DAYS: z.coerce.number().int().min(0).max(36500).default(14),
  /** The hub's address as webhook senders reach it (webhook URLs). Default http://HOST:PORT. */
  HUB_PUBLIC_URL: z.url().optional(),
  /**
   * Chromium for the bots' browser (milestone 5). Unset: playwright-core's own lookup
   * (PLAYWRIGHT_BROWSERS_PATH). Nothing is ever downloaded; without a browser the hub still starts
   * and the browser tools answer with a clear error.
   */
  BROWSER_EXECUTABLE_PATH: z.string().min(1).optional(),
  /** The browser closes after this long without use (no task, no live view). */
  BROWSER_IDLE_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * 60_000),
  /** How long a task waits in line for the profile before its tool call fails. */
  BROWSER_QUEUE_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60_000),
  /**
   * Test-only: comma-separated origins (http://127.0.0.1:5123) the browser may reach although
   * they are on loopback. Never the hub itself. Empty in production.
   */
  BROWSER_TEST_ALLOW_ORIGINS: z.string().default(""),
  /**
   * Chromium's own sandbox. auto (default): on unless the hub runs as root (Chromium refuses to
   * start sandboxed as root). Production should not run the hub as root.
   */
  BROWSER_SANDBOX: z.enum(["auto", "on", "off"]).default("auto"),
  /** V-07: largest file a person can upload to their workspace. */
  WORKSPACE_UPLOAD_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 1024 * 1024),
  /** M5 step C: the most a person's whole workspace (all their bots) may hold. Default 1 GB. */
  WORKSPACE_MAX_TOTAL_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(1024 * 1024 * 1024),
  /**
   * M6 step B: where the hub calls Slack's Web API (and, through apps.connections.open, Socket Mode).
   * Default Slack's own; the fake Slack (`pnpm --filter hub fake-slack`) for development and tests.
   */
  SLACK_API_BASE: z.url().default("https://slack.com/api"),
  /** Longest wait between Socket Mode reconnects (backoff from 1 s, doubling). */
  SLACK_RECONNECT_MAX_MS: z.coerce.number().int().positive().default(60_000),
  /** Socket Mode: no frame from Slack for this long → the connection is replaced (a silent drop). */
  SLACK_IDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),
  /** How long a colleague's Slack question waits for the owner's decision. */
  SLACK_REQUEST_TTL_HOURS: z.coerce.number().positive().default(24),
  /** "Anslut": Slack's redirect back to the hub. Default ${WEB_ORIGIN}/api/slack/oauth/callback. */
  SLACK_OAUTH_REDIRECT_URI: z.url().optional(),
  /**
   * N-01, web push: the VAPID key pair (base64url, as `npx web-push generate-vapid-keys` prints them). Left out:
   * the hub generates a pair once and keeps it in the database (the private key encrypted with SECRETS_KEY).
   */
  VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  VAPID_PRIVATE_KEY: z.string().min(1).optional(),
  /** The push services' contact for this hub: mailto:… or https://…. Default https://<WEB_ORIGIN's host>. */
  VAPID_SUBJECT: z
    .string()
    .regex(/^(mailto:|https:\/\/)/, "VAPID_SUBJECT måste börja med mailto: eller https://")
    .optional(),
  /** Tests and local fakes only: push to any address (normally only the known push services over https). */
  PUSH_ALLOW_ANY_ENDPOINT: boolFromEnv,
  /** V-06, run_code: wall time, memory, source and output limits. */
  CODE_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  CODE_MEMORY_MB: z.coerce.number().int().positive().default(64),
  CODE_MAX_SOURCE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(100 * 1024),
  CODE_MAX_OUTPUT_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(256 * 1024),
});

export interface Config {
  nodeEnv: string;
  host: string;
  port: number;
  databaseUrl: string;
  authMode: "dev" | "google";
  /** M7: Google sign-in; null in dev mode. */
  google: GoogleAuthConfig | null;
  /** Sign-in attempts per IP and minute. */
  loginRateLimitPerMin: number;
  webhookRateLimitPerMin: number;
  /** Fastify's trustProxy: the proxies' addresses, or false. */
  trustProxy: string[] | false;
  /** null: the default folder next to the source. */
  migrationsDir: string | null;
  secretsKey: Buffer;
  webOrigin: string;
  /** Secure cookies: COOKIE_SECURE=true, or WEB_ORIGIN is https. */
  cookieSecure: boolean;
  /** "__Host-redaktionen_session" when secure (HTTPS), else "redaktionen_session". */
  sessionCookieName: string;
  sessionTtlMs: number;
  dataDir: string;
  providersFile: string;
  emailTransport: "dev-outbox";
  approvalTtlMs: number;
  contextHistoryTokens: number;
  /** M6 step C: the latest earlier runs whose answers carry their tool calls in the history. */
  contextToolTraceRuns: number;
  /** Speed: see CONTEXT_RESULT_MINUTES, CONTEXT_RESULT_TOKENS, TRANSCRIPT_RETENTION_HOURS (0 minutes = no replay). */
  contextResultMs: number;
  contextResultTokens: number;
  transcriptRetentionMs: number;
  /** Speed: see QUICK_ACK, PARALLEL_TOOLS, TOOL_SEARCH_REMEMBER_HOURS. */
  quickAck: boolean;
  goalCheck: boolean;
  /** M1: see AUTO_MEMORY, AUTO_MEMORY_DELAY_SEC. */
  autoMemory: boolean;
  autoMemoryDelayMs: number;
  /** M2: see MEMORY_PROFILE_TOKENS. */
  memoryProfileTokens: number;
  parallelTools: boolean;
  /** R5: see RESEARCH_PART_STEPS. */
  researchPartSteps: number;
  toolSearchRememberMs: number;
  webFetchAllowLoopback: boolean;
  /** See SEARCH_API_KEY. */
  searchApiKey: string | null;
  searchApiUrl: string;
  transcription: { url: string; model: string; apiKey: string | null } | null;
  /** See MAP_TILE_URL, MAP_GEOCODE_URL. */
  mapTileUrl: string;
  mapGeocodeUrl: string;
  /** See GMAIL_REST_ATTACHMENTS. */
  gmailRestAttachments: boolean;
  gmailApiUrl: string;
  devAuthAllowRemote: boolean;
  logLevel: string;
  connectors: ConnectorConfig;
  /** B-07: wait before retrying a model that did not answer. */
  providerRetryDelayMs: number;
  /** Routine scheduler tick; 0 = off. */
  schedulerIntervalMs: number;
  /** G-09: months log rows are kept before the daily retention job deletes them; 0 = forever. */
  activityRetentionMonths: number;
  /** Days browser screenshots are kept before the scheduler deletes them; 0 = forever. */
  browserScreenshotRetentionDays: number;
  /** Base of webhook URLs, without a trailing slash. */
  publicUrl: string;
  browser: BrowserConfig;
  /** V-07: the workspace's upload limit. */
  workspace: { uploadMaxBytes: number; maxTotalBytes: number };
  /** V-06: run_code's limits. */
  code: CodeConfig;
  /** M6 step B: the Slack bridge. */
  slack: SlackConfig;
  /** M7 step B: connector tools loaded on demand (search_tools). */
  toolSearch: ToolSearchConfig;
  /** N-01: web push. */
  push: PushConfig;
}

export interface PushConfig {
  /** Both from env, or both null: generated once and kept in the database. */
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  /** The VAPID `sub` claim (mailto: or https:). */
  subject: string;
  allowAnyEndpoint: boolean;
  timeoutMs: number;
}

/**
 * M7 step B: when a bot set to toolLoading "auto" searches for its connector tools instead of getting
 * them all, and how many search_tools returns. Constants, not environment variables.
 */
export interface ToolSearchConfig {
  /** "auto" searches when the bot's offered connector tools are more than this many … */
  autoThresholdTools: number;
  /** … or when their schemas are estimated at more than this many tokens. */
  autoThresholdTokens: number;
  /** Tools search_tools returns at most. */
  topK: number;
}

export const TOOL_SEARCH_DEFAULTS: ToolSearchConfig = { autoThresholdTools: 25, autoThresholdTokens: 8000, topK: 8 };

export interface GoogleAuthConfig {
  clientId: string;
  clientSecret: string;
  issuer: string;
  redirectUri: string;
  /** Lower-case domains whose Workspace members may join on first sign-in. */
  allowedDomains: string[];
}

export interface SlackConfig {
  /** Web API base, without a trailing slash (default https://slack.com/api). */
  apiBase: string;
  /** Socket Mode reconnect backoff: first wait and longest wait. */
  reconnectBaseMs: number;
  reconnectMaxMs: number;
  /**
   * Socket Mode idle watchdog: no frame from Slack for this long and the socket is treated as dead
   * (a half-open TCP drop never fires "close") and replaced. Default when absent: 5 minutes.
   */
  idleTimeoutMs?: number;
  /** How long a colleague's request waits for the owner. */
  requestTtlMs: number;
  /** Web API: retries after a rate-limit answer (429 + Retry-After), and the longest wait honoured. */
  maxRetries: number;
  maxRetryAfterMs: number;
  /**
   * "Anslut": where Slack sends the browser back after the owner allows the bot's app. Default
   * ${WEB_ORIGIN}/api/slack/oauth/callback (through the app's /api proxy); it goes into every app's manifest.
   */
  oauthRedirectUri?: string;
  /** The page the callback ends on (it closes the window). Default ${WEB_ORIGIN}/slack-klar. */
  doneUrl?: string;
}

export interface CodeConfig {
  timeoutMs: number;
  memoryBytes: number;
  maxSourceBytes: number;
  maxOutputBytes: number;
}

export interface BrowserConfig {
  /** null: playwright-core's default lookup. */
  executablePath: string | null;
  idleMs: number;
  queueTimeoutMs: number;
  /** Test-only loopback origins the network lock lets through (never the hub). */
  testAllowOrigins: string[];
  /** Tests: how often a waiting task looks again whether the holder's run has ended. */
  staleCheckMs: number;
  /** Chromium's sandbox (BROWSER_SANDBOX resolved: auto = on unless running as root). */
  sandbox: boolean;
}

export interface ConnectorConfig {
  /** Test hook: resolver/transport for the connector SSRF rules (see connectors/net.ts). */
  net?: Partial<import("./connectors/net.js").ConnectorNet>;
  oauthRedirectUri: string;
  returnUrl: string;
  commandsEnabled: boolean;
  /** See CONNECTOR_AUTO_ACCESS. */
  autoAccess: boolean;
  toolTimeoutMs: number;
  connectTimeoutMs: number;
  sessionIdleMs: number;
  resultMaxChars: number;
  /** Most tools stored per connector; the rest are ignored at sync. */
  maxTools: number;
  /** Longest tool description kept (characters). */
  maxDescription: number;
  /** Largest input schema kept (JSON characters). */
  maxSchemaChars: number;
}

/** True for addresses that only accept connections from this machine. */
export function isLoopbackHost(host: string): boolean {
  const h = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h) || h === "::ffff:127.0.0.1";
}

/** Loads the repo-root .env (if present) into process.env without overriding set values. */
export function loadDotEnv(): void {
  const file = path.join(repoRoot, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Ogiltig konfiguration:\n${lines.join("\n")}`);
  }
  const e = parsed.data;
  // AUTH_MODE=dev lets anyone log in as anyone: never expose it to the network by accident.
  if (e.AUTH_MODE === "dev" && !isLoopbackHost(e.HOST) && !e.DEV_AUTH_ALLOW_REMOTE) {
    throw new Error(
      `Ogiltig konfiguration: AUTH_MODE=dev låter vem som helst logga in som vem som helst, ` +
        `men HOST=${e.HOST} gör hubben nåbar från nätverket. Använd HOST=127.0.0.1 (eller ::1/localhost), ` +
        `eller sätt DEV_AUTH_ALLOW_REMOTE=true om du verkligen vill exponera utvecklingsinloggningen.`,
    );
  }
  const webOrigin = e.WEB_ORIGIN.replace(/\/+$/, "");
  let originUrl: URL;
  try {
    originUrl = new URL(webOrigin);
  } catch {
    throw new Error(`Ogiltig konfiguration: WEB_ORIGIN=${e.WEB_ORIGIN} är ingen adress (t.ex. https://redaktionen.example.se).`);
  }
  const httpsOrigin = originUrl.protocol === "https:";
  const cookieSecure = e.COOKIE_SECURE || httpsOrigin;
  let google: GoogleAuthConfig | null = null;
  if (e.AUTH_MODE === "google") {
    // M7: the dev login can never be on together with Google sign-in.
    if (e.DEV_AUTH_ALLOW_REMOTE) {
      throw new Error(
        "Ogiltig konfiguration: DEV_AUTH_ALLOW_REMOTE gäller bara utvecklingsinloggningen och får inte vara på med AUTH_MODE=google. Ta bort raden.",
      );
    }
    if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) {
      throw new Error("Ogiltig konfiguration: AUTH_MODE=google kräver GOOGLE_CLIENT_ID och GOOGLE_CLIENT_SECRET (se docs/drift.md).");
    }
    if (!httpsOrigin && !isLoopbackHost(originUrl.hostname)) {
      throw new Error(`Ogiltig konfiguration: med AUTH_MODE=google måste WEB_ORIGIN vara https (nu ${webOrigin}); bara localhost får använda http.`);
    }
    google = {
      clientId: e.GOOGLE_CLIENT_ID,
      clientSecret: e.GOOGLE_CLIENT_SECRET,
      issuer: e.GOOGLE_OIDC_ISSUER.replace(/\/+$/, ""),
      redirectUri: e.AUTH_REDIRECT_URI ?? `${webOrigin}/api/auth/google/callback`,
      allowedDomains: e.AUTH_ALLOWED_DOMAINS.split(",")
        .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
        .filter(Boolean),
    };
  }
  const trustProxy = e.TRUST_PROXY.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    nodeEnv: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    authMode: e.AUTH_MODE,
    google,
    loginRateLimitPerMin: e.LOGIN_RATE_LIMIT_PER_MIN,
    webhookRateLimitPerMin: e.WEBHOOK_RATE_LIMIT_PER_MIN,
    trustProxy: trustProxy.length ? trustProxy : false,
    migrationsDir: e.MIGRATIONS_DIR ? path.resolve(e.MIGRATIONS_DIR) : null,
    secretsKey: Buffer.from(e.SECRETS_KEY, "base64"),
    webOrigin,
    cookieSecure,
    sessionCookieName: cookieSecure ? "__Host-redaktionen_session" : "redaktionen_session",
    sessionTtlMs: e.SESSION_TTL_DAYS * 24 * 3600 * 1000,
    dataDir: path.resolve(e.DATA_DIR),
    providersFile: path.resolve(e.PROVIDERS_FILE),
    emailTransport: e.EMAIL_TRANSPORT,
    approvalTtlMs: e.APPROVAL_TTL_HOURS * 3600 * 1000,
    contextHistoryTokens: e.CONTEXT_HISTORY_TOKENS,
    contextToolTraceRuns: e.CONTEXT_TOOL_TRACE_RUNS,
    contextResultMs: e.CONTEXT_RESULT_MINUTES * 60_000,
    contextResultTokens: e.CONTEXT_RESULT_TOKENS,
    transcriptRetentionMs: e.TRANSCRIPT_RETENTION_HOURS * 3600 * 1000,
    quickAck: e.QUICK_ACK,
    goalCheck: e.GOAL_CHECK,
    autoMemory: e.AUTO_MEMORY,
    autoMemoryDelayMs: e.AUTO_MEMORY_DELAY_SEC * 1000,
    memoryProfileTokens: e.MEMORY_PROFILE_TOKENS,
    parallelTools: e.PARALLEL_TOOLS,
    researchPartSteps: e.RESEARCH_PART_STEPS,
    toolSearchRememberMs: e.TOOL_SEARCH_REMEMBER_HOURS * 3600 * 1000,
    toolSearch: { ...TOOL_SEARCH_DEFAULTS },
    webFetchAllowLoopback: e.WEB_FETCH_ALLOW_LOOPBACK,
    searchApiKey: e.SEARCH_API_KEY ?? null,
    searchApiUrl: e.SEARCH_API_URL,
    transcription: e.TRANSCRIPTION_URL && e.TRANSCRIPTION_MODEL ?
      { url: e.TRANSCRIPTION_URL, model: e.TRANSCRIPTION_MODEL, apiKey: e.TRANSCRIPTION_API_KEY ?? null } : null,
    mapTileUrl: e.MAP_TILE_URL,
    mapGeocodeUrl: e.MAP_GEOCODE_URL,
    gmailRestAttachments: e.GMAIL_REST_ATTACHMENTS,
    gmailApiUrl: e.GMAIL_API_URL,
    devAuthAllowRemote: e.DEV_AUTH_ALLOW_REMOTE,
    logLevel: e.LOG_LEVEL,
    providerRetryDelayMs: e.PROVIDER_RETRY_DELAY_MS,
    schedulerIntervalMs: e.SCHEDULER_INTERVAL_MS,
    activityRetentionMonths: e.ACTIVITY_RETENTION_MONTHS,
    browserScreenshotRetentionDays: e.BROWSER_SCREENSHOT_RETENTION_DAYS,
    publicUrl: (e.HUB_PUBLIC_URL ?? `http://${e.HOST.includes(":") ? `[${e.HOST}]` : e.HOST}:${e.PORT}`).replace(/\/$/, ""),
    browser: {
      executablePath: e.BROWSER_EXECUTABLE_PATH ?? null,
      idleMs: e.BROWSER_IDLE_MS,
      queueTimeoutMs: e.BROWSER_QUEUE_TIMEOUT_MS,
      testAllowOrigins: e.BROWSER_TEST_ALLOW_ORIGINS.split(",")
        .map((o) => o.trim())
        .filter(Boolean)
        .map((o) => new URL(o).origin),
      staleCheckMs: 2000,
      sandbox: resolveSandbox(e.BROWSER_SANDBOX),
    },
    workspace: { uploadMaxBytes: e.WORKSPACE_UPLOAD_MAX_BYTES, maxTotalBytes: e.WORKSPACE_MAX_TOTAL_BYTES },
    slack: {
      apiBase: e.SLACK_API_BASE.replace(/\/+$/, ""),
      reconnectBaseMs: 1000,
      reconnectMaxMs: e.SLACK_RECONNECT_MAX_MS,
      idleTimeoutMs: e.SLACK_IDLE_TIMEOUT_MS,
      requestTtlMs: e.SLACK_REQUEST_TTL_HOURS * 3600 * 1000,
      maxRetries: 3,
      maxRetryAfterMs: 60_000,
      oauthRedirectUri: e.SLACK_OAUTH_REDIRECT_URI ?? `${webOrigin}/api/slack/oauth/callback`,
      doneUrl: `${webOrigin}/slack-klar`,
    },
    push: {
      vapidPublicKey: e.VAPID_PUBLIC_KEY && e.VAPID_PRIVATE_KEY ? e.VAPID_PUBLIC_KEY : null,
      vapidPrivateKey: e.VAPID_PUBLIC_KEY && e.VAPID_PRIVATE_KEY ? e.VAPID_PRIVATE_KEY : null,
      subject: e.VAPID_SUBJECT ?? `https://${originUrl.host}`,
      allowAnyEndpoint: e.PUSH_ALLOW_ANY_ENDPOINT,
      timeoutMs: 10_000,
    },
    code: {
      timeoutMs: e.CODE_TIMEOUT_MS,
      memoryBytes: e.CODE_MEMORY_MB * 1024 * 1024,
      maxSourceBytes: e.CODE_MAX_SOURCE_BYTES,
      maxOutputBytes: e.CODE_MAX_OUTPUT_BYTES,
    },
    connectors: {
      oauthRedirectUri: e.OAUTH_REDIRECT_URI ?? `${e.WEB_ORIGIN.replace(/\/$/, "")}/api/connectors/oauth/callback`,
      returnUrl: new URL(e.CONNECTOR_RETURN_URL ?? "/kopplingar", e.WEB_ORIGIN).href,
      commandsEnabled: e.CONNECTOR_COMMANDS_ENABLED,
      autoAccess: e.CONNECTOR_AUTO_ACCESS,
      toolTimeoutMs: e.MCP_TOOL_TIMEOUT_MS,
      connectTimeoutMs: e.MCP_CONNECT_TIMEOUT_MS,
      sessionIdleMs: e.MCP_SESSION_IDLE_MS,
      resultMaxChars: e.MCP_RESULT_MAX_CHARS,
      maxTools: 100,
      maxDescription: 2000,
      maxSchemaChars: 32_000,
    },
  };
}

/** BROWSER_SANDBOX: on/off as given; auto = on unless the hub runs as root. */
export function resolveSandbox(
  mode: "auto" | "on" | "off",
  uid: number | null = typeof process.getuid === "function" ? process.getuid() : null,
): boolean {
  if (mode === "on") return true;
  if (mode === "off") return false;
  return uid !== 0;
}
