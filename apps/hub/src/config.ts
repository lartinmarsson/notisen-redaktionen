import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const boolFromEnv = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  AUTH_MODE: z.enum(["dev"]).default("dev"),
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
  CONTEXT_HISTORY_TOKENS: z.coerce.number().int().positive().default(8000),
  WEB_FETCH_ALLOW_LOOPBACK: boolFromEnv,
  LOG_LEVEL: z.string().default("info"),
});

export interface Config {
  nodeEnv: string;
  host: string;
  port: number;
  databaseUrl: string;
  authMode: "dev";
  secretsKey: Buffer;
  webOrigin: string;
  cookieSecure: boolean;
  sessionTtlMs: number;
  dataDir: string;
  providersFile: string;
  emailTransport: "dev-outbox";
  approvalTtlMs: number;
  contextHistoryTokens: number;
  webFetchAllowLoopback: boolean;
  logLevel: string;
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
  return {
    nodeEnv: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    authMode: e.AUTH_MODE,
    secretsKey: Buffer.from(e.SECRETS_KEY, "base64"),
    webOrigin: e.WEB_ORIGIN,
    cookieSecure: e.COOKIE_SECURE,
    sessionTtlMs: e.SESSION_TTL_DAYS * 24 * 3600 * 1000,
    dataDir: path.resolve(e.DATA_DIR),
    providersFile: path.resolve(e.PROVIDERS_FILE),
    emailTransport: e.EMAIL_TRANSPORT,
    approvalTtlMs: e.APPROVAL_TTL_HOURS * 3600 * 1000,
    contextHistoryTokens: e.CONTEXT_HISTORY_TOKENS,
    webFetchAllowLoopback: e.WEB_FETCH_ALLOW_LOOPBACK,
    logLevel: e.LOG_LEVEL,
  };
}
